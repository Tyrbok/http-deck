import type { EnvironmentScope } from './environments'
import { handlerVariablesFit } from './handler-contract'
import type { Variables } from './variables'

export type GlobalSnapshot = { epoch: string; revision: number; variables: Variables }
export type GlobalChange = { scope: EnvironmentScope; epoch: string; revision: number }

export function validGlobalScope(scope: unknown): scope is EnvironmentScope {
  if (!scope || typeof scope !== 'object') return false
  const value = scope as EnvironmentScope
  return typeof value.workspaceId === 'string' && value.workspaceId.length > 0 && value.workspaceId.length <= 1024 &&
    typeof value.rootKey === 'string' && /^[a-f0-9]{64}$/.test(value.rootKey)
}

export function validGlobalVariables(value: unknown): value is Variables {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && handlerVariablesFit(value as Variables)
}

export function validGlobalSnapshot(value: GlobalSnapshot): boolean {
  return Boolean(value && typeof value.epoch === 'string' && value.epoch.length > 0 && value.epoch.length <= 128 &&
    Number.isSafeInteger(value.revision) && value.revision >= 0 && validGlobalVariables(value.variables))
}
