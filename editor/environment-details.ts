import type { EditorState } from './controller'
import { fileLocation } from '../src/http/file-location'
import { environmentName } from '../src/http/environment-preference-contract'

type State = Pick<EditorState, 'source' | 'ready' | 'environmentBusy' | 'environmentError' |
  'environmentStatus' | 'environmentRoot' | 'environmentDiscovery' | 'environment' | 'environmentOptions'> &
  Partial<Pick<EditorState, 'environmentPreferenceBusy' | 'environmentPreferenceError' | 'environmentPreferenceMessage'>>

// A value-free view model: never pass environment configurations to the modal.
export function environmentDetails(state: State) {
  const location = fileLocation(state.source)
  const discovery = state.environmentDiscovery
  const busy = !state.ready || state.environmentBusy || state.environmentPreferenceBusy
  const missing = Boolean(state.environment && !state.environmentOptions.some((option) => option.id === state.environment))
  const failed = Boolean(location.error || state.environmentError || state.environmentPreferenceError || missing)
  const found = discovery?.files ?? []
  const tone = busy ? 'loading' : !failed && found.length > 0 ? 'success' : 'warning'
  const selected = state.environmentOptions.find((option) => option.id === state.environment)
  return {
    tone,
    label: tone === 'loading' ? 'Checking environment files'
      : tone === 'success' ? 'Environment files found' : 'Check environment setup',
    summary: busy ? 'Looking for environment files…'
      : failed ? location.error || (state.environmentPreferenceError || missing ? state.environmentPreferenceMessage : '') || state.environmentStatus
      : !found.length ? 'No environment files were found in the searched directories.'
      : !state.environmentOptions.length ? 'Environment files were loaded, but they define no environments.'
      : 'Environment files are available. Select an environment to use its values.',
    directive: location.error ? 'Invalid @http-file directive. Search was not started.'
      : location.filePath ? `# @http-file ${location.filePath}`
      : 'No @http-file directive. Only the workspace root is searched.',
    root: state.environmentRoot || 'The workspace root has not been verified.',
    directories: discovery?.directories ?? [],
    files: found.map((file) => ({
      path: file.path,
      status: !file.loaded ? 'Not loaded' : failed ? 'Not in use — discovery failed'
        : selected?.files?.includes(file.path) ? 'Used by selected environment' : 'Loaded'
    })),
    selection: selected ? `Workspace environment: ${selected.name}`
      : missing ? `Workspace environment unavailable here: ${environmentName(state.environment)}`
      : 'No environment selected. Only file variables and session globals are used.',
    rules: [
      'Optional, temporary directive: # @http-file path/to/requests.http (or // @http-file …), once in the preamble before the first request or ###.',
      'Use a literal path relative to this workspace root, with / separators. Absolute paths, .. and template variables are not allowed. The declared directory must exist.',
      'With a directive, search its directory and each parent up to the workspace root. Without one, search only the root. Other folders and .http contents are never scanned.',
      'Look for http-client.env.json and http-client.private.env.json. For each environment, use the nearest public and private definitions; private overrides public. File variables override both.',
      'The directive is a declared location, not an identity verified by Orca. It does not enable persistent responses. Use Reload after editing JSON files.',
      'The selected environment is remembered in Orca storage for this workspace and shared by all its HTTP editors, with or without a directive. Only its identifier is saved, not variables. An unavailable environment never falls back to another; No environment clears the shared preference.'
    ]
  }
}
