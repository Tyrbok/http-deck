import type { OrcaFrameApi } from 'orca/frame'
import type {} from '../src/protocol'
import type { ProjectEnvironmentResult } from '../src/http/environments'

export type ProjectEnvironments = {
  read(workspaceId: string, filePath: string | null, signal: AbortSignal): Promise<ProjectEnvironmentResult>
  onDidChange(listener: (workspaceId: string | null) => void): { dispose(): void }
}

export function environmentHint(root: string, status: string, preference: string): string {
  return [root ? `Environment root: ${root}` : '', status, preference].filter(Boolean).join('\n')
}

export function createProjectEnvironments(orca: Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>): ProjectEnvironments {
  return {
    read: (workspaceId, filePath, signal) => orca.plugin.request('http.environments.read', { workspaceId, filePath }, { signal }),
    onDidChange(listener) {
      let disposed = false
      let events = 0
      const initial = events
      const subscription = orca.on('workspace.changed', ({ context }) => {
        events++
        if (!disposed) listener(context?.workspaceId ?? null)
      })
      // Events replay the context, but also handle hosts where delivery has not happened yet.
      void orca.host.call('workspace.readContext').then((context) => {
        if (!disposed && events === initial) listener(context?.workspaceId ?? null)
      }).catch(() => {
        if (!disposed && events === initial) listener(null)
      })
      return { dispose() { disposed = true; subscription.dispose() } }
    }
  }
}
