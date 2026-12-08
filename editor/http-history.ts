import type { PluginBridgeApi } from 'orca/host'
import type {} from '../src/protocol'
import type { EnvironmentScope } from '../src/http/environments'
import type { HandlerOutput } from '../src/http/handler-contract'
import type { HistoryDetail, HistoryEntry } from '../src/http-history'

export type WorkspaceHistory = {
  list(scope: EnvironmentScope, signal: AbortSignal): Promise<HistoryEntry[]>
  get(scope: EnvironmentScope, id: string, signal: AbortSignal): Promise<HistoryDetail | null>
  sameEndpoint(scope: EnvironmentScope, id: string, signal: AbortSignal): Promise<string[] | null>
  saveHandlerOutput(scope: EnvironmentScope, id: string, output: HandlerOutput, signal: AbortSignal): Promise<boolean>
  clear(scope: EnvironmentScope, signal: AbortSignal): Promise<{ cleared: number; cleanupIncomplete: boolean }>
}

export function createWorkspaceHistory(plugin: PluginBridgeApi): WorkspaceHistory {
  return {
    list: (scope, signal) => plugin.request('http.history.list', { scope }, { signal, timeoutMs: 10000 }),
    get: (scope, id, signal) => plugin.request('http.history.get', { scope, id }, { signal, timeoutMs: 10000 }),
    sameEndpoint: (scope, id, signal) => plugin.request('http.history.sameEndpoint', { scope, id }, { signal, timeoutMs: 10000 }),
    saveHandlerOutput: (scope, id, output, signal) =>
      plugin.request('http.history.output', { scope, id, output }, { signal, timeoutMs: 10000 }),
    clear: (scope, signal) => plugin.request('http.history.clear', { scope }, { signal, timeoutMs: 10000 })
  }
}
