import type { OrcaWorkerApi } from 'orca/worker'
import type {} from './protocol'
import { executeRequest, type HttpResult } from './http/transport'
import {
  extractPreRequest, hasNoLogDirective, parseRequest, parseRequestWithVariables, requestFits,
  withoutResponseHandlers
} from './http/requests'
import { createResponseStore, RESPONSE_CLEANUP_INTERVAL_MS } from './responses'
import { setInterval, clearInterval } from 'node:timers'
import { checkProjectScope, readProjectEnvironments } from './project-environments'
import { createHandlerRunner } from './http/handlers'
import { createProjectGlobals } from './project-globals'
import { createEnvironmentPreferenceStore } from './environment-preference'
import { randomUUID } from 'node:crypto'
import { createHttpHistoryStore, HTTP_HISTORY_CLEANUP_INTERVAL_MS } from './http-history'
import { requestCaptureText, validRequestVariableMap } from './http/request-variables'
import { resolveRequestWithVariables, type Variables } from './http/variables'
import { preRequestContextFits } from './http/handler-contract'
import type { HttpRunOutput } from './http/run-contract'

type Transport = (source: string, signal: AbortSignal) => Promise<HttpResult>
const MAX_RUN_OUTPUT_BYTES = 192 * 1024

type ScheduleCleanup = (cleanup: () => Promise<void>) => () => void
const scheduleCleanup: ScheduleCleanup = (cleanup) => {
  const timer = setInterval(() => { void cleanup() }, Math.min(RESPONSE_CLEANUP_INTERVAL_MS, HTTP_HISTORY_CLEANUP_INTERVAL_MS))
  timer.unref()
  return () => clearInterval(timer)
}

export function createWorker(transport: Transport = executeRequest, schedule: ScheduleCleanup = scheduleCleanup) {
  const active = new Set<AbortController>()
  const handlers = createHandlerRunner()
  let stopCleanup: (() => void) | undefined
  let clearGlobals = () => {}
  return {
    default(orca: OrcaWorkerApi) {
      const responses = createResponseStore(orca.storage)
      const httpHistory = createHttpHistoryStore(orca.storage)
      // Startup and hourly maintenance share the same queue as accepted saves/Clear.
      // Storage failures are retried next time, without logging response data.
      let maintenance: Promise<void> | undefined
      const cleanup = () => maintenance ??= Promise.all([responses.cleanup(), httpHistory.cleanup()])
        .then(() => {}).catch(() => {}).finally(() => { maintenance = undefined })
      void cleanup()
      stopCleanup?.()
      stopCleanup = schedule(cleanup)
      const globals = createProjectGlobals((change) => orca.panels.post('http.globals.changed', change))
      const preferences = createEnvironmentPreferenceStore(orca.storage, (change) => orca.panels.post('http.environment.preference.changed', change))
      const authorizePreference = async (scope: Parameters<typeof checkProjectScope>[1], signal: AbortSignal) => {
        if (!await checkProjectScope(orca, scope, signal)) throw new Error('The active project changed or is unavailable. Reload before using its environment preference.')
        signal.throwIfAborted()
      }
      const authorizeHistory = async (scope: Parameters<typeof checkProjectScope>[1], signal: AbortSignal) => {
        signal.throwIfAborted()
        if (!await checkProjectScope(orca, scope, signal)) throw new Error('The active project changed or is unavailable.')
        signal.throwIfAborted()
      }
      orca.panels.handle('http.environment.preference.read', (input, context) =>
        preferences.read(input?.scope, () => authorizePreference(input?.scope, context.signal)))
      orca.panels.handle('http.environment.preference.write', (input, context) =>
        preferences.write(input?.scope, input?.selection, () => authorizePreference(input?.scope, context.signal)))
      clearGlobals = globals.clear
      orca.panels.handle('http.globals.read', async (input, context) => {
        if (!await checkProjectScope(orca, input?.scope, context.signal)) throw new Error('The active project changed or is unavailable. Reload before reading project variables.')
        context.signal.throwIfAborted()
        return globals.read(input.scope)
      })
      orca.panels.handle('http.globals.write', async (input, context) => {
        if (!await checkProjectScope(orca, input?.scope, context.signal)) throw new Error('The active project changed or is unavailable. Project variables were not updated.')
        context.signal.throwIfAborted()
        return globals.write(input.scope, input.variables)
      })
      orca.panels.handle('http.handler.run', (input, context) => handlers.run(input, context.signal))
      orca.panels.handle('http.environments.read', async (input, context) => {
        const controller = new AbortController()
        const cancel = () => controller.abort()
        context.signal.addEventListener('abort', cancel, { once: true })
        if (context.signal.aborted) cancel()
        active.add(controller)
        try {
          return await readProjectEnvironments(orca, input?.workspaceId, input?.filePath, controller.signal)
        } finally {
          context.signal.removeEventListener('abort', cancel)
          active.delete(controller)
        }
      })
      orca.panels.handle('http.response.read', (_input, context) => responses.read(context.panel.id, null))
      orca.panels.handle('http.response.save', (input, context) => responses.save(context.panel.id, null, input?.response))
      orca.panels.handle('http.response.clear', (_input, context) => responses.clear(context.panel.id, null))
      orca.panels.handle('http.response.matches', (input) => responses.matches(input?.source, input?.hash))
      orca.panels.handle('http.response.get', (input, context) => responses.get(context.panel.id, null, input?.key))
      orca.panels.handle('http.response.identify', (input) => responses.identify(input?.sources))
      orca.panels.handle('http.history.list', async (input, context) =>
        httpHistory.list(input?.scope, () => authorizeHistory(input?.scope, context.signal)))
      orca.panels.handle('http.history.get', async (input, context) =>
        httpHistory.get(input?.scope, input?.id, () => authorizeHistory(input?.scope, context.signal)))
      orca.panels.handle('http.history.sameEndpoint', (input, context) =>
        httpHistory.sameEndpoint(input?.scope, input?.id, () => authorizeHistory(input?.scope, context.signal), context.signal))
      orca.panels.handle('http.history.output', async (input, context) =>
        httpHistory.saveHandlerOutput(input?.scope, input?.id, input?.output, () => authorizeHistory(input?.scope, context.signal)))
      orca.panels.handle('http.history.clear', (input, context) =>
        httpHistory.clear(input?.scope, () => authorizeHistory(input?.scope, context.signal)))
      // Registering a handler never sends a request; only an explicit editor action calls it.
      orca.panels.handle('http.run', async (input, context) => {
        if (
          !input || typeof input !== 'object' || typeof input.source !== 'string' ||
          !requestFits(input.source)
        ) {
          return {
            result: { ok: false, code: 'invalid_request', message: 'Expected a request smaller than 48 KiB.' },
            history: 'not_saved' as const
          }
        }
        const scope = input.scope ? { ...input.scope } : undefined
        const noLog = hasNoLogDirective(input.source)
        const preRequest = extractPreRequest(input.source)
        const hasPreRequest = preRequest.script !== undefined
        if (preRequest.error || (hasPreRequest
          ? !scope || !preRequestContextFits(input.preRequestContext)
          : input.preRequestContext !== undefined)) {
          return {
            result: {
              ok: false, code: 'invalid_request',
              message: preRequest.error ?? (hasPreRequest
                ? 'Inline request scripts require a valid context and verified workspace. No request was sent.'
                : 'Invalid request.')
            },
            history: noLog ? 'excluded' as const : 'not_saved' as const
          }
        }
        let capturedRequest: ReturnType<typeof parseRequest> | undefined
        if (!hasPreRequest) {
          try { capturedRequest = parseRequest(input.source) } catch {}
        }
        const controller = new AbortController()
        const cancel = () => controller.abort()
        context.signal.addEventListener('abort', cancel, { once: true })
        if (context.signal.aborted) cancel()
        active.add(controller)
        try {
          if (scope !== undefined && !await checkProjectScope(orca, scope, controller.signal)) {
            return {
              result: { ok: false, code: 'invalid_request', message: 'The active project changed or is unavailable. Reload environments before running.' },
              history: 'unavailable' as const
            }
          }
          let requestSource = input.source
          let preRequestCapture: ReturnType<typeof parseRequestWithVariables> | undefined
          if (hasPreRequest) {
            if (!scope || !input.preRequestContext || !preRequestContextFits(input.preRequestContext)) {
              return {
                result: { ok: false, code: 'invalid_request', message: 'Inline request scripts require a verified workspace. No request was sent.' },
                history: noLog ? 'excluded' as const : 'not_saved' as const
              }
            }
            controller.signal.throwIfAborted()
            let template: string
            let beforeScript: ReturnType<typeof parseRequest>
            try {
              template = withoutResponseHandlers(preRequest.source)
              const base = Object.assign(
                Object.create(null) as Variables,
                input.preRequestContext.globals,
                input.preRequestContext.environment.public,
                input.preRequestContext.environment.private,
                input.preRequestContext.file
              )
              const before = resolveRequestWithVariables(template, base, { allowUnresolved: true }).text
              if (/^[ \t]*[<>][ \t]*\{%/m.test(before)) throw new Error('Inline scripts cannot be introduced by variables.')
              beforeScript = parseRequest(before, { allowVariableReferences: true })
            } catch {
              return {
                result: {
                  ok: false, code: 'invalid_request',
                  message: 'Inline request is invalid or exceeds its limits. No request was sent.'
                },
                history: noLog ? 'excluded' as const : 'not_saved' as const
              }
            }
            const method = beforeScript.method
            const origin = new URL(beforeScript.url).origin
            const outcome = await handlers.runPreRequest({
              script: preRequest.script,
              context: input.preRequestContext
            }, controller.signal)
            if (!outcome.ok) {
              const cancelled = outcome.code === 'cancelled' || controller.signal.aborted
              return {
                result: {
                  ok: false, code: cancelled ? 'cancelled' : 'invalid_request',
                  message: cancelled ? 'Inline request script cancelled.'
                    : outcome.code === 'limit'
                      ? 'Inline request script exceeded its execution limit. No request was sent.'
                      : 'Inline request script failed. No request was sent.'
                },
                history: noLog ? 'excluded' as const : 'not_saved' as const
              }
            }
            controller.signal.throwIfAborted()
            if (!await checkProjectScope(orca, scope, controller.signal)) {
              return {
                result: { ok: false, code: 'invalid_request', message: 'The active project changed or is unavailable. No request was sent.' },
                history: noLog ? 'excluded' as const : 'not_saved' as const
              }
            }
            try {
              const variables = Object.assign(
                Object.create(null) as Variables,
                input.preRequestContext.globals,
                input.preRequestContext.environment.public,
                input.preRequestContext.environment.private,
                input.preRequestContext.file,
                outcome.variables
              )
              const expanded = resolveRequestWithVariables(template, variables)
              if (/^[ \t]*[<>][ \t]*\{%/m.test(expanded.text)) {
                throw new Error('Inline scripts cannot be introduced by variables.')
              }
              preRequestCapture = parseRequestWithVariables(expanded.text, expanded.ranges)
              const { request } = preRequestCapture
              if (request.method !== method || new URL(request.url).origin !== origin) {
                throw new Error('Inline request scripts cannot change the request method or origin.')
              }
              requestSource = requestCaptureText(request)
              if (!requestFits(requestSource)) throw new Error('The effective request exceeds its limit.')
            } catch {
              return {
                result: {
                  ok: false, code: 'invalid_request',
                  message: 'Inline request script produced an invalid request. No request was sent.'
                },
                history: noLog ? 'excluded' as const : 'not_saved' as const
              }
            }
            controller.signal.throwIfAborted()
            if (!await checkProjectScope(orca, scope, controller.signal)) {
              return {
                result: { ok: false, code: 'invalid_request', message: 'The active project changed or is unavailable. No request was sent.' },
                history: noLog ? 'excluded' as const : 'not_saved' as const
              }
            }
            controller.signal.throwIfAborted()
          }
          const result = await transport(requestSource, controller.signal)
          if (preRequestCapture) {
            const { request, variables: requestVariables } = preRequestCapture
            const output: HttpRunOutput = { result, history: noLog ? 'excluded' : 'not_saved', request }
            if (requestVariables !== undefined) {
              const withVariables = { ...output, requestVariables }
              // Keep the response and capture when the optional map would overflow the bridge.
              if (new TextEncoder().encode(JSON.stringify(withVariables)).byteLength <= MAX_RUN_OUTPUT_BYTES) {
                return withVariables
              }
            }
            return output
          }
          if (!result.ok) return { result, history: noLog ? 'excluded' as const : 'not_saved' as const }
          if (noLog) return { result, history: 'excluded' as const }
          if (!scope || !capturedRequest || controller.signal.aborted) {
            return { result, history: 'unavailable' as const }
          }
          const environment = typeof input.environment === 'string' && input.environment.length <= 128
            ? input.environment : undefined
          const variables = capturedRequest &&
            validRequestVariableMap(requestCaptureText(capturedRequest), input.variables)
            ? input.variables : undefined
          const id = randomUUID()
          try {
            const saved = await httpHistory.add(scope, id, {
              completedAt: Date.now(),
              request: {
                ...capturedRequest,
                ...(environment ? { environment } : {}),
                ...(variables ? { variables } : {})
              },
              response: result
            }, () => authorizeHistory(scope, controller.signal))
            return {
              result, history: saved ? 'saved' as const : 'too_large' as const,
              ...(saved ? { historyId: id } : {})
            }
          } catch {
            return { result, history: 'unavailable' as const }
          }
        } finally {
          context.signal.removeEventListener('abort', cancel)
          active.delete(controller)
        }
      })
    },
    deactivate() {
      clearGlobals()
      handlers.dispose()
      stopCleanup?.()
      stopCleanup = undefined
      for (const controller of active) controller.abort()
      active.clear()
    }
  }
}

const worker = createWorker()

export default function activate(orca: OrcaWorkerApi) {
  worker.default(orca)
}

export function deactivate() {
  worker.deactivate()
}
