import type { PluginBridgeApi } from 'orca/host'
import type {} from '../src/protocol'
import type { EnvironmentScope } from '../src/http/environments'
import type { GlobalChange, GlobalSnapshot } from '../src/http/global-contract'
import type { Variables } from '../src/http/variables'

export type ProjectGlobals = {
  read(scope: EnvironmentScope, signal: AbortSignal): Promise<GlobalSnapshot>
  write(scope: EnvironmentScope, variables: Variables, signal: AbortSignal): Promise<GlobalSnapshot>
  onDidChange(listener: (change: GlobalChange) => void): { dispose(): void }
}

export function createProjectGlobals(bridge: Pick<PluginBridgeApi, 'request' | 'on'>): ProjectGlobals {
  return {
    read: (scope, signal) => bridge.request('http.globals.read', { scope }, { signal }),
    write: (scope, variables, signal) => bridge.request('http.globals.write', { scope, variables }, { signal }),
    onDidChange: (listener) => bridge.on('http.globals.changed', listener)
  }
}
