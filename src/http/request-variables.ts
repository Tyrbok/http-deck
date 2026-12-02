export type RequestVariableRange = {
  name: string
  start: number
  length: number
}

export type RequestVariableMap = RequestVariableRange[]

export type RequestCaptureShape = {
  method: string
  url: string
  headers: [string, string][]
  body?: string
}

export const MAX_REQUEST_VARIABLES = 4096
// Keep the resolved request and its optional metadata under Orca's 192 KiB bridge budget.
export const MAX_REQUEST_VARIABLE_MAP_BYTES = 128 * 1024

const variableName = /^[A-Za-z_][A-Za-z0-9_.-]*$/
const encoder = new TextEncoder()

export function requestCaptureText(request: RequestCaptureShape): string {
  const head = [
    `${request.method} ${request.url}`,
    ...request.headers.map(([name, value]) => `${name}: ${value}`)
  ].join('\n')
  return request.body === undefined ? head : `${head}\n\n${request.body}`
}

export function validRequestVariableMap(text: string, value: unknown): value is RequestVariableMap {
  if (!Array.isArray(value) || value.length > MAX_REQUEST_VARIABLES) return false
  let previousStart = -1
  let previousEnd = 0
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const range = item as Record<string, unknown>
    if (Object.keys(range).length !== 3 ||
      !Object.hasOwn(range, 'name') || !Object.hasOwn(range, 'start') || !Object.hasOwn(range, 'length') ||
      typeof range.name !== 'string' || range.name.length > 128 || !variableName.test(range.name) ||
      !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.length) ||
      Number(range.start) < 0 || Number(range.length) < 0 ||
      Number(range.start) + Number(range.length) > text.length ||
      Number(range.start) < previousStart || Number(range.start) < previousEnd) return false
    previousStart = Number(range.start)
    previousEnd = Number(range.start) + Number(range.length)
  }
  try {
    return encoder.encode(JSON.stringify(value)).byteLength <= MAX_REQUEST_VARIABLE_MAP_BYTES
  } catch {
    return false
  }
}
