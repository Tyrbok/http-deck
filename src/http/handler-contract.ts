import { VARIABLE_NAME, type Variables } from './variables'

export const MAX_HANDLER_VARIABLE_BYTES = 48 * 1024
export const MAX_HANDLER_VARIABLES = 256
export const MAX_HANDLER_TESTS = 100
export const MAX_HANDLER_LOG_ENTRIES = 100
export const MAX_HANDLER_OUTPUT_BYTES = 16 * 1024
export const MAX_HANDLER_OUTPUT_ENTRY_BYTES = 2 * 1024
export const MAX_PRE_REQUEST_CONTEXT_BYTES = 128 * 1024

export type HandlerInput = { script: string; body: string; status: number; truncated: boolean }
export type PreRequestContext = {
  globals: Variables
  file: Variables
  environment: { public: Variables; private: Variables }
}
export type PreRequestInput = { kind: 'pre-request'; script: string; context: PreRequestContext }
export type QuickJSInput = HandlerInput | PreRequestInput
export type HandlerOutput = {
  tests: Array<{ name: string; status: 'passed' | 'failed' | 'not-run'; message?: string }>
  logs: string[]
  truncated: boolean
  stopped: boolean
}
export type HandlerResult =
  | { ok: true; variables: Variables; output?: HandlerOutput }
  | { ok: false; code: 'invalid_response' | 'script_error' | 'limit' | 'cancelled' | 'unavailable'; message: string }
export type RunHandler = (input: HandlerInput, signal: AbortSignal) => Promise<HandlerResult>

export function handlerOutputFits(output: unknown): output is HandlerOutput {
  if (!output || typeof output !== 'object') return false
  const candidate = output as Partial<HandlerOutput>
  if (!Array.isArray(candidate.tests) || candidate.tests.length > MAX_HANDLER_TESTS ||
    !Array.isArray(candidate.logs) || candidate.logs.length > MAX_HANDLER_LOG_ENTRIES ||
    typeof candidate.truncated !== 'boolean' || typeof candidate.stopped !== 'boolean') return false
  let bytes = 0
  for (const item of candidate.tests) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() ||
      new TextEncoder().encode(item.name).byteLength > 256 ||
      !['passed', 'failed', 'not-run'].includes(item.status)) return false
    bytes += new TextEncoder().encode(item.name).byteLength
    if (item.message !== undefined) {
      if (typeof item.message !== 'string' || new TextEncoder().encode(item.message).byteLength > 256) return false
      bytes += new TextEncoder().encode(item.message).byteLength
    }
  }
  for (const line of candidate.logs) {
    if (typeof line !== 'string') return false
    const size = new TextEncoder().encode(line).byteLength
    if (size > MAX_HANDLER_OUTPUT_ENTRY_BYTES) return false
    bytes += size
  }
  return bytes <= MAX_HANDLER_OUTPUT_BYTES
}

// Response-derived values are literal strings, not another layer of templates.
export function validHandlerVariable(name: string, value: unknown): value is string {
  return name.length <= 128 && /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name) &&
    !['__proto__', 'constructor', 'prototype'].includes(name) &&
    typeof value === 'string' && value.length <= 16 * 1024 &&
    !value.includes('{{') && !value.includes('}}')
}

export function handlerVariablesFit(variables: Variables): boolean {
  const entries = Object.entries(variables)
  return entries.length <= MAX_HANDLER_VARIABLES &&
    entries.every(([name, value]) => validHandlerVariable(name, value)) &&
    new TextEncoder().encode(JSON.stringify(variables)).byteLength <= MAX_HANDLER_VARIABLE_BYTES
}

function variableMapFits(value: unknown, maxBytes: number, maxValueLength: number): value is Variables {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return entries.length <= MAX_HANDLER_VARIABLES &&
    entries.every(([name, item]) => VARIABLE_NAME.test(name) && name.length <= 128 &&
      typeof item === 'string' && item.length <= maxValueLength) &&
    new TextEncoder().encode(JSON.stringify(value)).byteLength <= maxBytes
}

export function preRequestContextFits(value: unknown): value is PreRequestContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const context = value as Record<string, unknown>
  if (Object.keys(context).length !== 3 ||
    !Object.hasOwn(context, 'globals') || !Object.hasOwn(context, 'file') ||
    !Object.hasOwn(context, 'environment')) return false
  if (!variableMapFits(context.globals, MAX_HANDLER_VARIABLE_BYTES, 16 * 1024) ||
    !variableMapFits(context.file, MAX_HANDLER_VARIABLE_BYTES, 48 * 1024)) return false
  if (!context.environment || typeof context.environment !== 'object' || Array.isArray(context.environment)) return false
  const environment = context.environment as Record<string, unknown>
  if (Object.keys(environment).length !== 2 ||
    !Object.hasOwn(environment, 'public') || !Object.hasOwn(environment, 'private') ||
    !variableMapFits(environment.public, MAX_PRE_REQUEST_CONTEXT_BYTES, 64 * 1024) ||
    !variableMapFits(environment.private, MAX_PRE_REQUEST_CONTEXT_BYTES, 64 * 1024)) return false
  return new TextEncoder().encode(JSON.stringify(value)).byteLength <= MAX_PRE_REQUEST_CONTEXT_BYTES
}
