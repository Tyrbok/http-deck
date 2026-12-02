// Bundled into vendor/quickjs-worker.cjs. Never load document code in Node's VM.
import { parentPort, workerData } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
// Resolve the CommonJS variant: its loader remains valid after CJS bundling
// (the ESM variant relies on import.meta.url, which a CJS bundle cannot retain).
import quickjs = require('quickjs-emscripten-core')
import variantModule = require('@jitl/quickjs-wasmfile-release-sync')
import {
  handlerVariablesFit, validHandlerVariable, MAX_HANDLER_TESTS, MAX_HANDLER_LOG_ENTRIES,
  MAX_HANDLER_OUTPUT_BYTES, MAX_HANDLER_OUTPUT_ENTRY_BYTES, type HandlerInput, type HandlerOutput,
  type HandlerResult, type PreRequestInput, type QuickJSInput
} from './handler-contract'
import type { Variables } from './variables'

type QuickJSContext = ReturnType<
  Awaited<ReturnType<typeof quickjs.newQuickJSWASMModuleFromVariant>>['newContext']
>

function setupRequestApi(
  context: QuickJSContext,
  input: PreRequestInput,
  variables: Variables,
  markInvalid: () => void,
  nextAssignment: () => number
) {
  const getVariable = context.newFunction('get', (...args) => {
    if (args.length !== 1 || context.typeof(args[0]) !== 'string') {
      markInvalid()
      throw new Error('request.variables.get requires a variable name.')
    }
    const name = context.getString(args[0])
    return Object.hasOwn(variables, name) ? context.newString(variables[name]) : context.null
  })
  const setVariable = context.newFunction('set', (...args) => {
    if (args.length !== 2 || context.typeof(args[0]) !== 'string' || context.typeof(args[1]) !== 'string') {
      markInvalid()
      throw new Error('request.variables.set requires a variable name and a string value.')
    }
    const name = context.getString(args[0])
    const value = context.getString(args[1])
    if (nextAssignment() >= 256 || !validHandlerVariable(name, value)) {
      markInvalid()
      throw new Error('Invalid or excessive inline request variable assignment.')
    }
    Object.defineProperty(variables, name, { value, enumerable: true, configurable: true, writable: true })
    if (!handlerVariablesFit(variables)) {
      markInvalid()
      throw new Error('Inline request variables exceed their limits.')
    }
  })
  const getEnvironment = context.newFunction('get', (...args) => {
    if (args.length !== 1 || context.typeof(args[0]) !== 'string') {
      markInvalid()
      throw new Error('request.environment.get requires a variable name.')
    }
    const name = context.getString(args[0])
    const { private: privateValues, public: publicValues } = input.context.environment
    const value = Object.hasOwn(privateValues, name) ? privateValues[name]
      : Object.hasOwn(publicValues, name) ? publicValues[name] : undefined
    return value === undefined ? context.null : context.newString(value)
  })
  context.setProp(context.global, '__requestVariablesGet', getVariable)
  context.setProp(context.global, '__requestVariablesSet', setVariable)
  context.setProp(context.global, '__requestEnvironmentGet', getEnvironment)
  const setup = context.evalCode(`
    globalThis.request = Object.freeze({
      variables: Object.freeze({ get: __requestVariablesGet, set: __requestVariablesSet }),
      environment: Object.freeze({ get: __requestEnvironmentGet })
    });
    delete globalThis.__requestVariablesGet;
    delete globalThis.__requestVariablesSet;
    delete globalThis.__requestEnvironmentGet;
  `, 'request-api.js', { type: 'global' })
  getVariable.dispose()
  setVariable.dispose()
  getEnvironment.dispose()
  return setup
}

async function execute(input: QuickJSInput): Promise<HandlerResult> {
  const preRequest = 'kind' in input && input.kind === 'pre-request'
  const base = {
    ...variantModule.default,
    importModuleLoader: async () => require('@jitl/quickjs-wasmfile-release-sync/emscripten-module')
  }
  const QuickJS = await quickjs.newQuickJSWASMModuleFromVariant(quickjs.newVariant(base, {
    wasmBinary: Uint8Array.from(readFileSync(join(__dirname, 'quickjs.wasm'))).buffer,
    emscriptenModule: { print: () => {}, printErr: () => {} }
  }))
  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(8 * 1024 * 1024)
  runtime.setMaxStackSize(256 * 1024)
  const deadline = performance.now() + 250
  const output: HandlerOutput = { tests: [], logs: [], truncated: false, stopped: false }
  let interrupted = false
  runtime.setInterruptHandler(() => interrupted ||= output.stopped || performance.now() >= deadline)
  const context = runtime.newContext()
  const variables: Variables = Object.create(null)
  const tests: Array<{ name: string; callback: ReturnType<typeof context.newFunction> }> = []
  let assignments = 0
  let invalid = false
  let activeTest: HandlerOutput['tests'][number] | undefined
  let outputBytes = 0
  const setTestMessage = (item: HandlerOutput['tests'][number], text: string) => {
    let message = text
    while (new TextEncoder().encode(message).byteLength > 256) message = message.slice(0, -1)
    const size = new TextEncoder().encode(message).byteLength
    if (outputBytes + size <= MAX_HANDLER_OUTPUT_BYTES) {
      outputBytes += size
      item.message = message
    } else output.truncated = true
  }
  try {
    const setup = preRequest
      ? setupRequestApi(context, input as PreRequestInput, variables, () => { invalid = true }, () => assignments++)
      : context.evalCode(`globalThis.response = Object.freeze({
        status: ${(input as HandlerInput).status}, body: JSON.parse(${JSON.stringify((input as HandlerInput).body)})
      }); globalThis.client = { global: {} }; globalThis.console = {};`, 'response-data.js', { type: 'global' })
    if (setup.error) {
      setup.error.dispose()
      return {
        ok: false, code: 'script_error',
        message: preRequest ? 'Could not prepare the inline request script within its limits.'
          : 'Could not prepare the response handler within its limits.'
      }
    }
    setup.value.dispose()
    if (!preRequest) {
    const set = context.newFunction('set', (...args) => {
      if (output.stopped) return
      if (args.length !== 2 || context.typeof(args[0]) !== 'string' || context.typeof(args[1]) !== 'string') {
        invalid = true
        throw new Error('client.global.set requires a variable name and a string value.')
      }
      const name = context.getString(args[0])
      const value = context.getString(args[1])
      if (++assignments > 256 || !validHandlerVariable(name, value)) {
        invalid = true
        throw new Error('Invalid or excessive response variable assignment.')
      }
      variables[name] = value
      if (!handlerVariablesFit(variables)) {
        invalid = true
        throw new Error('Response variables exceed their limits.')
      }
    })
    const test = context.newFunction('test', (...args) => {
      if (output.stopped) return
      if (args.length !== 2 || context.typeof(args[0]) !== 'string' || context.typeof(args[1]) !== 'function') {
        invalid = true
        throw new Error('client.test requires a name and callback.')
      }
      if (tests.length >= MAX_HANDLER_TESTS) {
        invalid = true
        throw new Error('Too many response handler tests.')
      }
      const name = context.getString(args[0])
      const nameBytes = new TextEncoder().encode(name).byteLength
      if (!name.trim() || nameBytes > 256 || outputBytes + nameBytes > MAX_HANDLER_OUTPUT_BYTES) {
        invalid = true
        throw new Error('Invalid response handler test name.')
      }
      outputBytes += nameBytes
      tests.push({ name, callback: args[1].dup() })
    })
    const assert = context.newFunction('assert', (...args) => {
      if (output.stopped) return
      if ((args.length !== 1 && args.length !== 2) || context.typeof(args[0]) !== 'boolean' ||
        (args.length === 2 && context.typeof(args[1]) !== 'string')) {
        invalid = true
        throw new Error('client.assert requires a boolean and optional string message.')
      }
      if (context.getNumber(args[0]) !== 1) {
        if (!activeTest) {
          invalid = true
          throw new Error('client.assert may only fail inside client.test.')
        }
        activeTest.status = 'failed'
        setTestMessage(activeTest, args[1] ? context.getString(args[1]) : 'Assertion failed.')
      }
    })
    const log = context.newFunction('log', (...args) => {
      if (output.stopped) return
      if (args.some((arg) => context.typeof(arg) !== 'string')) {
        invalid = true
        throw new Error('Handler logs accept string values only.')
      }
      if (output.logs.length >= MAX_HANDLER_LOG_ENTRIES) {
        output.truncated = true
        return
      }
      const line = args.map((arg) => context.getString(arg)).join(' ')
      const encoded = new TextEncoder().encode(line)
      if (encoded.byteLength > MAX_HANDLER_OUTPUT_ENTRY_BYTES ||
        outputBytes + encoded.byteLength > MAX_HANDLER_OUTPUT_BYTES) {
        output.truncated = true
        return
      }
      outputBytes += encoded.byteLength
      output.logs.push(line)
    })
    const exit = context.newFunction('exit', () => {
      if (output.stopped) return
      output.stopped = true
      throw new Error('Response handler exited.')
    })
    const client = context.getProp(context.global, 'client')
    const global = context.getProp(client, 'global')
    context.setProp(global, 'set', set)
    context.setProp(client, 'test', test)
    context.setProp(client, 'assert', assert)
    context.setProp(client, 'log', log)
    context.setProp(client, 'exit', exit)
    const console = context.getProp(context.global, 'console')
    context.setProp(console, 'log', log)
    console.dispose()
    global.dispose()
    client.dispose()
    set.dispose(); test.dispose(); assert.dispose(); log.dispose(); exit.dispose()
    }
    const result = context.evalCode(input.script, preRequest ? 'pre-request.js' : 'response-handler.js', { type: 'global' })
    const failed = Boolean(result.error)
    // Never dump guest errors: messages, getters and stacks can contain secrets.
    if (result.error) result.error.dispose()
    else result.value.dispose()
    if (interrupted && !output.stopped) return {
      ok: false, code: 'limit',
      message: preRequest ? 'The inline request script exceeded its execution limit.'
        : 'The response handler exceeded its execution limit.'
    }
    if (failed && !output.stopped || invalid || runtime.hasPendingJob()) {
      return {
        ok: false, code: 'script_error',
        message: preRequest ? 'Inline request script failed. Check its syntax and supported APIs. No request was sent.'
          : 'Response handler failed. Check its syntax, response paths and supported APIs. No variables were updated.'
      }
    }
    if (!output.stopped) {
      for (const registered of tests) {
        const testResult: HandlerOutput['tests'][number] = { name: registered.name, status: 'passed' }
        activeTest = testResult
        const called = context.callFunction(registered.callback, context.undefined)
        if (called.error) {
          called.error.dispose()
          if (output.stopped) testResult.status = 'not-run'
          else {
            testResult.status = 'failed'
            setTestMessage(testResult, 'Test callback failed.')
          }
        } else {
          const returnedValue = context.typeof(called.value)
          called.value.dispose()
          if (returnedValue !== 'undefined') {
            testResult.status = 'failed'
            setTestMessage(testResult, 'Test callbacks must not return a value or Promise.')
          }
        }
        output.tests.push(testResult)
        activeTest = undefined
        if (interrupted && !output.stopped) return { ok: false, code: 'limit', message: 'The response handler exceeded its execution limit.' }
        if (output.stopped) {
          for (let pending = tests.indexOf(registered) + 1; pending < tests.length; pending++) {
            output.tests.push({ name: tests[pending].name, status: 'not-run' })
          }
          break
        }
      }
    } else {
      for (const registered of tests) {
        output.tests.push({ name: registered.name, status: 'not-run' })
      }
    }
    if (invalid || runtime.hasPendingJob()) {
      return {
        ok: false, code: 'script_error',
        message: preRequest ? 'Inline request script failed. Check its syntax and supported APIs. No request was sent.'
          : 'Response handler failed. Check its syntax, response paths and supported APIs. No variables were updated.'
      }
    }
    return preRequest ? { ok: true, variables } : { ok: true, variables, output }
  } finally {
    for (const registered of tests) registered.callback.dispose()
    context.dispose()
    runtime.dispose()
  }
}

void execute(workerData).then(
  (result) => parentPort?.postMessage(result),
  () => parentPort?.postMessage({ ok: false, code: 'script_error', message: 'The response handler failed or exceeded its memory limit. No variables were updated.' })
)
