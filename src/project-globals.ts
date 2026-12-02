import { randomUUID } from 'node:crypto'
import type { EnvironmentScope } from './http/environments'
import { validGlobalScope, validGlobalVariables, type GlobalChange, type GlobalSnapshot } from './http/global-contract'
import type { Variables } from './http/variables'

export const MAX_GLOBAL_PROJECTS = 32
const key = (scope: EnvironmentScope) => JSON.stringify([scope.workspaceId, scope.rootKey])

// Worker-session state only: never reads or writes storage/environment files.
// Writes contain new assignments, not a caller's possibly stale cached set.
export function createProjectGlobals(notify: (change: GlobalChange) => void = () => {}) {
  const epoch = randomUUID()
  let revision = 0
  const projects = new Map<string, { scope: EnvironmentScope; variables: Variables }>()
  const read = (scope: EnvironmentScope): GlobalSnapshot => {
    if (!validGlobalScope(scope)) throw new Error('Invalid project variable scope.')
    return { epoch, revision, variables: { ...projects.get(key(scope))?.variables } }
  }
  const changed = (scope: EnvironmentScope) => {
    // A failed notification cannot undo an accepted write. Readers also refresh
    // before Run, so a missed event never authorizes sending cached credentials.
    try { notify({ scope: { ...scope }, epoch, revision }) } catch {}
  }
  return {
    read,
    write(scope: EnvironmentScope, assignments: Variables): GlobalSnapshot {
      if (!validGlobalScope(scope) || !validGlobalVariables(assignments)) throw new Error('Invalid response variable assignments.')
      const id = key(scope)
      const previous = projects.get(id)
      if (Object.entries(assignments).every(([name, value]) => previous?.variables[name] === value)) return read(scope)
      const variables = { ...previous?.variables, ...assignments }
      if (!validGlobalVariables(variables)) throw new Error('Project response variables exceed their limits. No variables were updated.')
      projects.delete(id)
      projects.set(id, { scope: { ...scope }, variables })
      revision++
      while (projects.size > MAX_GLOBAL_PROJECTS) {
        const oldest = projects.keys().next().value!
        const evicted = projects.get(oldest)!
        projects.delete(oldest)
        changed(evicted.scope)
      }
      changed(scope)
      return read(scope)
    },
    clear() { projects.clear(); revision++ }
  }
}
