import type { EnvironmentScope } from '../src/http/environments'
import type { HistoryEntry } from '../src/http-history'
import {
  closestEarlierEntry, comparedResponse, comparisonCandidates, entryPresent, newHistoryComparison,
  type HistoryComparison
} from './history-comparison'
import type { WorkspaceHistory } from './http-history'

export const HISTORY_COMPARISON_ANCHOR_MISSING = 'The selected history entry is no longer available. Choose another response.'

type ComparisonContext = {
  scope: EnvironmentScope | undefined
  available: boolean
  disposed: boolean
  entries: HistoryEntry[]
  selectedId: string | null
  detailId: string | undefined
  comparison: HistoryComparison | null
}
type ComparisonHost = {
  read(): ComparisonContext
  publish(comparison: HistoryComparison | null): void
  anchorUnavailable(): void
}
type RefreshedComparison = {
  next: HistoryComparison | null
  anchorMissing: boolean
  resume?: () => Promise<void> | undefined
}

export function createHistoryComparisonSession(
  history: Pick<WorkspaceHistory, 'get' | 'sameEndpoint'> | undefined,
  { read, publish, anchorUnavailable }: ComparisonHost
) {
  let active: AbortController | undefined
  const cancel = () => {
    active?.abort()
    active = undefined
  }
  const readActive = (scope: EnvironmentScope, abort: AbortController) => {
    const context = read()
    return context.available && active === abort && !abort.signal.aborted &&
      context.scope?.workspaceId === scope.workspaceId && context.scope.rootKey === scope.rootKey
      ? context : undefined
  }

  const choose = async (id: string) => {
    const { comparison: current, scope: projectScope, available, entries } = read()
    if (!history || !projectScope || !available || !current || current.matching ||
      id === current.comparisonId || (id && !entryPresent(comparisonCandidates(entries, current), id))) return
    cancel()
    if (!id) {
      publish({ ...current, comparisonId: '', result: null, message: '' })
      return
    }

    const scope = { ...projectScope }
    const abort = new AbortController()
    active = abort
    const loading = { ...current, comparisonId: id, result: null, message: 'Loading saved responses…' }
    const isCurrent = () => {
      const comparison = readActive(scope, abort)?.comparison
      return comparison?.baselineId === loading.baselineId && comparison.comparisonId === id
    }
    const finish = (result: HistoryComparison['result'], message = '') => {
      const comparison = read().comparison
      if (!comparison) return
      active = undefined
      publish({ ...comparison, comparisonId: result ? id : '', result, message })
    }
    const readResponse = async (entryId: string) => {
      const detail = await history.get(scope, entryId, abort.signal)
      return detail?.id === entryId ? comparedResponse(detail) : null
    }

    publish(loading)
    try {
      if (!isCurrent()) return
      // Revalidate both captures without retaining their Request or handler output.
      const baseline = await readResponse(loading.baselineId)
      if (!isCurrent()) return
      if (!baseline) {
        active = undefined
        return anchorUnavailable()
      }
      const comparison = await readResponse(id)
      if (!isCurrent()) return
      if (!comparison) return finish(null, 'That response is no longer available. Choose another response.')
      finish({ baseline, comparison })
    } catch {
      if (isCurrent()) finish(null, 'Could not load the saved responses. Choose a response to try again.')
    }
  }

  const findMatches = async (preferredId = '', preselect = true) => {
    const { comparison: current, scope: projectScope, available, entries } = read()
    if (!history || !projectScope || !available || !current) return
    const anchor = entries.find((entry) => entry.id === current.baselineId)
    if (!anchor) return anchorUnavailable()
    cancel()
    const scope = { ...projectScope }
    const abort = new AbortController()
    active = abort
    const matching: HistoryComparison = {
      ...current, showAll: false, matching: true, sameEndpointIds: [], comparisonId: '', result: null, message: 'Finding saved runs for this endpoint…'
    }
    const isCurrent = () => readActive(scope, abort)?.comparison === matching

    publish(matching)
    try {
      const ids = await history.sameEndpoint(scope, anchor.id, abort.signal)
      if (!isCurrent()) return
      active = undefined
      if (!ids) return anchorUnavailable()
      const ready: HistoryComparison = {
        ...matching, matching: false, sameEndpointIds: ids,
        message: !preferredId && !preselect ? current.message : ''
      }
      const candidates = comparisonCandidates(read().entries, ready)
      const target = candidates.find((entry) => entry.id === preferredId) ??
        (preselect ? closestEarlierEntry(anchor, candidates) : undefined)
      publish(ready)
      if (target) await choose(target.id)
    } catch {
      if (isCurrent()) {
        active = undefined
        publish({ ...matching, matching: false, message: 'Could not find runs for this endpoint. Use Show all to choose a response.' })
      }
    }
  }

  return {
    async open() {
      const { comparison, scope, available, selectedId, detailId, entries } = read()
      if (!history || !scope || !available || !selectedId || detailId !== selectedId || comparison || entries.length < 2) return
      publish(newHistoryComparison(selectedId))
      await findMatches()
    },
    close() {
      const { comparison, disposed } = read()
      if (disposed || !comparison) return
      cancel()
      publish(null)
    },
    choose,
    async setShowAll(showAll: boolean) {
      const { comparison: current, available } = read()
      if (!available || !current || current.showAll === showAll) return
      if (!showAll) return findMatches(current.comparisonId)
      if (current.matching) cancel()
      publish({ ...current, showAll: true, matching: false, message: current.comparisonId ? current.message : '' })
    },
    cancel,
    pauseForRefresh() {
      const preselect = read().comparison?.matching ?? false
      cancel()
      const current = read().comparison
      return { preselect, next: current ? { ...current, matching: false, result: null, message: '' } : null }
    },
    reconcileRefresh(entries: HistoryEntry[], selectedId: string | null, preselect: boolean): RefreshedComparison {
      const current = read().comparison
      if (!current) return { next: null, anchorMissing: false }
      if (selectedId !== current.baselineId) return { next: null, anchorMissing: true }
      const targetRemoved = current.comparisonId && !entryPresent(entries, current.comparisonId)
      const preferredId = targetRemoved ? '' : current.comparisonId
      const next = {
        ...current, comparisonId: '', message: targetRemoved ? 'That response is no longer available. Choose another response.' : ''
      }
      return {
        next, anchorMissing: false,
        resume() {
          // A render can close the comparison before the list refresh finishes.
          if (read().comparison !== next) return
          return next.showAll ? choose(preferredId) : findMatches(preferredId, preselect && !next.message)
        }
      }
    }
  }
}
