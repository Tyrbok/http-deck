import { Worker } from 'node:worker_threads'
import { MAX_RESPONSE_BYTES } from './transport'
import { requestFits } from './requests'
import {
  handlerOutputFits, handlerVariablesFit, preRequestContextFits,
  type HandlerInput, type HandlerResult, type PreRequestInput, type QuickJSInput
} from './handler-contract'

const unavailable = (): HandlerResult => ({ ok: false, code: 'unavailable', message: 'The script runtime is unavailable.' })

export function createHandlerRunner() {
  const active = new Set<() => void>()
  let disposed = false

  const runInput = async (input: QuickJSInput, signal: AbortSignal): Promise<HandlerResult> => {
    const preRequest = Boolean(input && typeof input === 'object' && 'kind' in input && input.kind === 'pre-request')
    const fixedError = preRequest
      ? 'Inline request script failed. Check its syntax and supported APIs. No request was sent.'
      : 'Response handler failed. Check its syntax, response paths and supported APIs. No variables were updated.'
    const cancelMessage = preRequest ? 'Inline request script cancelled.' : 'Response handler cancelled.'
    const limitMessage = preRequest
      ? 'The inline request script exceeded its execution limit.'
      : 'The response handler exceeded its execution limit.'

    if (signal.aborted) return { ok: false, code: 'cancelled', message: cancelMessage }
    if (disposed || active.size >= 4) return unavailable()

    const script = input && typeof input === 'object' ? input.script : undefined
    if (typeof script !== 'string' || !requestFits(script) || (preRequest
      ? !preRequestContextFits(input.context)
      : !input || typeof input.body !== 'string' || !Number.isInteger(input.status) ||
        input.status < 100 || input.status > 599 || input.truncated !== false ||
        new TextEncoder().encode(input.body).byteLength > MAX_RESPONSE_BYTES)) {
      return {
        ok: false, code: 'invalid_response',
        message: preRequest ? 'The inline request script or its context is invalid.'
          : 'Response handlers require a complete JSON response within the size limit.'
      }
    }
    if (!preRequest) {
      try { JSON.parse(input.body) } catch {
        return { ok: false, code: 'invalid_response', message: 'Response handlers require a complete, valid JSON response.' }
      }
    }

    return new Promise((resolve) => {
      let worker: Worker
      try {
        worker = new Worker(new URL('../../vendor/quickjs-worker.cjs', import.meta.url), {
          workerData: input,
          // The thread is for responsiveness/termination; QuickJS/WASM is the
          // guest boundary. No document code runs in the Node thread itself.
          resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
          execArgv: [],
          env: {},
          stdout: true,
          stderr: true
        })
      } catch { resolve(unavailable()); return }
      worker.stdout?.resume()
      worker.stderr?.resume()
      let finished = false
      const finish = (result: HandlerResult) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        // Retain the shared concurrency slot until the thread really exits.
        void worker.terminate().then(() => { active.delete(cancel); resolve(result) }, () => { active.delete(cancel); resolve(unavailable()) })
      }
      const cancel = () => finish({ ok: false, code: 'cancelled', message: cancelMessage })
      const timer = setTimeout(() => finish({ ok: false, code: 'limit', message: limitMessage }), 2000)
      active.add(cancel)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      worker.once('message', (result: HandlerResult) => {
        const outputIsValid = result?.ok === true && (preRequest
          ? result.output === undefined
          : handlerOutputFits(result.output))
        if (result?.ok === true && result.variables && handlerVariablesFit(result.variables) && outputIsValid) finish(result)
        else if (result?.ok === false && ['script_error', 'limit'].includes(result.code)) {
          // Fixed messages only; never trust arbitrary thread/guest diagnostics.
          finish({ ok: false, code: result.code, message: result.code === 'limit' ? limitMessage : fixedError })
        } else finish(unavailable())
      })
      worker.once('error', () => finish(unavailable()))
      worker.once('exit', () => { if (!finished) finish(unavailable()) })
    })
  }

  return {
    run(input: HandlerInput, signal: AbortSignal): Promise<HandlerResult> {
      return runInput(input, signal)
    },
    runPreRequest(input: Omit<PreRequestInput, 'kind'>, signal: AbortSignal): Promise<HandlerResult> {
      return runInput({ ...input, kind: 'pre-request' }, signal)
    },
    dispose() {
      disposed = true
      for (const cancel of active) cancel()
    }
  }
}
