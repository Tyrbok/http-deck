import type { PluginBridgeApi } from 'orca/host'
import type {} from '../src/protocol'
import type { EnvironmentScope } from '../src/http/environments'
import { validEnvironmentPreference, type EnvironmentPreference, type EnvironmentPreferenceChange } from '../src/http/environment-preference-contract'

export type EnvironmentPreferences = {
  read(scope: EnvironmentScope, signal: AbortSignal): Promise<EnvironmentPreference>
  write(scope: EnvironmentScope, selection: string): Promise<EnvironmentPreference>
  onDidChange(listener: (change: EnvironmentPreferenceChange) => void): { dispose(): void }
}

export function createEnvironmentPreferences(plugin: PluginBridgeApi): EnvironmentPreferences {
  return {
    read: (scope, signal) => plugin.request('http.environment.preference.read', { scope }, { signal }),
    write: (scope, selection) => plugin.request('http.environment.preference.write', { scope, selection }),
    onDidChange: (listener) => plugin.on('http.environment.preference.changed', listener)
  }
}

export type PreferenceView = { selection: string; busy: boolean; error: string }

// The worker serializes all editors' mutations. This queue also preserves rapid
// local choices across Reload/context recreation, even when bridge calls lag.
export function createPreferenceSession(api: EnvironmentPreferences, update: (view: PreferenceView) => void) {
  type Context = {
    scope: EnvironmentScope; abort: AbortController; selection: string; error: string
    pending: number; version: number; dirty: boolean; reading?: Promise<boolean>; snapshot?: EnvironmentPreference
  }
  let current: Context | undefined
  let disposed = false
  let writes = Promise.resolve()
  const view = (context: Context): PreferenceView => ({
    selection: context.selection, busy: context.pending > 0 || Boolean(context.reading), error: context.error
  })
  const emit = (context: Context) => { if (!disposed && current === context) update(view(context)) }
  const accept = (context: Context, saved: EnvironmentPreference) => {
    if (!validEnvironmentPreference(saved)) throw new Error('Invalid preference snapshot.')
    if (context.snapshot?.epoch === saved.epoch && context.snapshot.revision > saved.revision) return false
    context.snapshot = saved
    return true
  }
  const refresh = (context = current): Promise<boolean> => {
    if (!context || disposed) return Promise.resolve(false)
    context.dirty = true
    if (context.reading) return context.reading
    context.reading = (async () => {
      let success = true
      while (context.dirty && current === context && !disposed) {
        context.dirty = false
        // Wait for every earlier local intent, not just writes from this context.
        let pending: Promise<void>
        do { pending = writes; await pending } while (pending !== writes)
        if (current !== context || disposed) return false
        const version = context.version
        try {
          const saved = await api.read(context.scope, context.abort.signal)
          if (current !== context || disposed) return false
          if (accept(context, saved) && context.pending === 0 && version === context.version) {
            context.selection = saved.selection
            context.error = ''
          }
          if (version !== context.version) context.dirty = true
        } catch {
          if (current === context && !disposed) context.error = 'Could not restore the workspace environment. Use Reload before running.'
          success = false
        }
      }
      return success && current === context && !disposed
    })().finally(() => {
      context.reading = undefined
      emit(context)
      if (context.dirty && current === context && !disposed) return refresh(context)
    })
    emit(context)
    return context.reading
  }
  const subscription = api.onDidChange((change) => {
    const context = current
    if (!context || change.scope?.workspaceId !== context.scope.workspaceId || change.scope.rootKey !== context.scope.rootKey) return
    if (change.epoch !== context.snapshot?.epoch || change.revision > (context.snapshot?.revision ?? -1)) void refresh(context)
  })
  return {
    async open(scope: EnvironmentScope) {
      current?.abort.abort()
      const context: Context = {
        scope: { ...scope }, abort: new AbortController(), selection: '', error: '', pending: 0, version: 0, dirty: false
      }
      current = context
      await refresh(context)
      return view(context)
    },
    refresh,
    set(selection: string) {
      const context = current
      if (!context || disposed) return
      const version = ++context.version
      context.selection = selection
      context.error = ''
      context.pending++
      writes = writes.then(async () => {
        try {
          const saved = await api.write(context.scope, selection)
          if (accept(context, saved) && version === context.version) {
            context.selection = saved.selection
            context.error = ''
          }
        } catch {
          if (version === context.version) context.error = 'Could not save the workspace environment. Use Reload or select it again.'
        } finally {
          context.pending--
          emit(context)
        }
      })
      emit(context)
    },
    async settled() {
      do { await writes; await current?.reading } while (current?.reading || current?.pending)
    },
    close() { current?.abort.abort(); current = undefined },
    dispose() { disposed = true; current?.abort.abort(); current = undefined; subscription.dispose() }
  }
}
