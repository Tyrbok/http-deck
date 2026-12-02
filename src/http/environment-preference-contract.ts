import type { EnvironmentScope } from './environments'

export type EnvironmentPreference = { epoch: string; revision: number; selection: string }
export type EnvironmentPreferenceChange = { scope: EnvironmentScope; epoch: string; revision: number }

export function environmentName(selection: string): string {
  try { return decodeURIComponent(selection.replace(/^file:/, '')) } catch { return '' }
}

export function validEnvironmentSelection(selection: unknown): selection is string {
  if (selection === '') return true
  if (typeof selection !== 'string' || selection.length > 1200 || !selection.startsWith('file:')) return false
  const name = environmentName(selection)
  try {
    return Boolean(name.trim() && name.length <= 128 && !/[\x00-\x1f\x7f]/.test(name) &&
      selection === `file:${encodeURIComponent(name)}`)
  } catch { return false }
}

export function validEnvironmentPreference(value: EnvironmentPreference): boolean {
  return Boolean(value && typeof value.epoch === 'string' && value.epoch.length > 0 && value.epoch.length <= 128 &&
    Number.isSafeInteger(value.revision) && value.revision >= 0 && validEnvironmentSelection(value.selection))
}
