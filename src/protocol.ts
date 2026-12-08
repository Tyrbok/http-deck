import type { ResponseInput, ResponseRecord, ResponseSnapshot } from './responses'
import type { EnvironmentScope, ProjectEnvironmentResult } from './http/environments'
import type { HandlerInput, HandlerOutput, HandlerResult, PreRequestContext } from './http/handler-contract'
import type { GlobalSnapshot, GlobalChange } from './http/global-contract'
import type { Variables } from './http/variables'
import type { RequestVariableMap } from './http/request-variables'
import type { EnvironmentPreference, EnvironmentPreferenceChange } from './http/environment-preference-contract'
import type { HttpRunOutput } from './http/run-contract'
import type { HistoryDetail, HistoryEntry } from './http-history'

declare module 'orca' {
  interface PluginRequests {
    'http.run': { input: { source: string; scope?: EnvironmentScope; environment?: string; variables?: RequestVariableMap; preRequestContext?: PreRequestContext }; output: HttpRunOutput }
    'http.handler.run': { input: HandlerInput; output: HandlerResult }
    'http.globals.read': { input: { scope: EnvironmentScope }; output: GlobalSnapshot }
    'http.globals.write': { input: { scope: EnvironmentScope; variables: Variables }; output: GlobalSnapshot }
    'http.environments.read': { input: { workspaceId: string; filePath?: string | null }; output: ProjectEnvironmentResult }
    'http.environment.preference.read': { input: { scope: EnvironmentScope }; output: EnvironmentPreference }
    'http.environment.preference.write': { input: { scope: EnvironmentScope; selection: string }; output: EnvironmentPreference }
    'http.response.read': { input: { id: string | null }; output: ResponseRecord }
    'http.response.save': { input: { id: string | null; response: ResponseInput }; output: ResponseRecord }
    'http.response.clear': { input: { id: string | null }; output: ResponseRecord }
    'http.response.matches': { input: { source: string; hash: string }; output: boolean }
    'http.response.get': { input: { id: string | null; key: string }; output: ResponseSnapshot | null }
    'http.response.identify': { input: { sources: string[] }; output: string[] }
    'http.history.list': { input: { scope: EnvironmentScope }; output: HistoryEntry[] }
    'http.history.get': { input: { scope: EnvironmentScope; id: string }; output: HistoryDetail | null }
    'http.history.sameEndpoint': { input: { scope: EnvironmentScope; id: string }; output: string[] | null }
    'http.history.output': { input: { scope: EnvironmentScope; id: string; output: HandlerOutput }; output: boolean }
    'http.history.clear': { input: { scope: EnvironmentScope }; output: { cleared: number; cleanupIncomplete: boolean } }
  }
  interface PluginPanelEvents {
    'http.globals.changed': GlobalChange
    'http.environment.preference.changed': EnvironmentPreferenceChange
  }
}
