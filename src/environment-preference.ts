import { createHash, randomUUID } from 'node:crypto'
import type { StorageApi } from 'orca/host'
import type { EnvironmentScope } from './http/environments'
import { validGlobalScope } from './http/global-contract'
import { validEnvironmentSelection, type EnvironmentPreferenceChange } from './http/environment-preference-contract'

type Storage = Pick<StorageApi, 'get' | 'set' | 'delete'>
type Authorize = () => Promise<void>

export function environmentPreferenceKey(scope: EnvironmentScope): string {
  if (!validGlobalScope(scope)) throw new Error('Invalid environment preference scope.')
  return 'environment-preference.workspace.' + createHash('sha256').update(JSON.stringify([scope.workspaceId, scope.rootKey])).digest('hex')
}

export function createEnvironmentPreferenceStore(storage: Storage, notify: (change: EnvironmentPreferenceChange) => void = () => {}) {
  const epoch = randomUUID()
  let revision = 0
  let tail = Promise.resolve()
  const enqueue = <T>(action: () => Promise<T>): Promise<T> => {
    const result = tail.then(action)
    tail = result.then(() => {}, () => {})
    return result
  }
  return {
    read(scope: EnvironmentScope, authorize: Authorize) {
      return enqueue(async () => {
        const key = environmentPreferenceKey(scope)
        await authorize()
        let value: unknown
        try { value = await storage.get(key) } catch { throw new Error('Could not read the workspace environment preference.') }
        await authorize()
        let selection = ''
        if (value !== null) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid workspace environment preference.')
          const record = value as { version?: unknown; selection?: unknown }
          if (Object.keys(record).length !== 2 || record.version !== 1 || !validEnvironmentSelection(record.selection)) {
            throw new Error('Invalid workspace environment preference.')
          }
          selection = record.selection
        }
        return { epoch, revision, selection }
      })
    },
    write(scope: EnvironmentScope, selection: string, authorize: Authorize) {
      return enqueue(async () => {
        const key = environmentPreferenceKey(scope)
        if (!validEnvironmentSelection(selection)) throw new Error('Invalid workspace environment selection.')
        // Validate inside the queue, immediately before accepting a mutation.
        // Once accepted, a close/focus change cannot undo its scoped storage write.
        await authorize()
        try {
          if (selection) await storage.set(key, { version: 1, selection })
          else await storage.delete(key)
        } catch { throw new Error('Could not save the workspace environment preference.') }
        revision++
        try { notify({ scope: { ...scope }, epoch, revision }) } catch {}
        return { epoch, revision, selection }
      })
    }
  }
}
