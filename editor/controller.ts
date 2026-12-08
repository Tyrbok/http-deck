import type { EditorDocumentApi } from 'orca/frame'
import { parseRequests, type RequestBlock } from '../src/http/requests'
import type { HttpResult } from '../src/http/transport'
import type { ResponseEntry, ResponseRecord, ResponseSnapshot } from '../src/responses'
import type { ResponseHistory } from './history'
import type { HistoryDetail, HistoryEntry } from '../src/http-history'
import type { HttpRunOutput } from '../src/http/run-contract'
import type { RequestVariableMap } from '../src/http/request-variables'
import type { WorkspaceHistory } from './http-history'
import { environmentVariables, readEnvironmentFiles, type EnvironmentCollection, type EnvironmentDiscovery, type EnvironmentFile, type EnvironmentOption, type EnvironmentScope } from '../src/http/environments'
import { fileLocation } from '../src/http/file-location'
import type { ProjectEnvironments } from './project-environments'
import { requestText } from './request'
import { cardSources, entryKey } from './response-cards'
import { handlerVariablesFit, type HandlerOutput, type PreRequestContext, type RunHandler } from '../src/http/handler-contract'
import type { Variables } from '../src/http/variables'
import type { ProjectGlobals } from './project-globals'
import { validGlobalSnapshot, type GlobalSnapshot } from '../src/http/global-contract'
import { createPreferenceSession, type EnvironmentPreferences, type PreferenceView } from './environment-preference'
import { environmentName } from '../src/http/environment-preference-contract'
import {
  closestEarlierEntry, comparedResponse, comparisonCandidates, entryPresent, newHistoryComparison,
  type HistoryComparison
} from './history-comparison'

export type EditorState = {
  ready: boolean
  readOnly: boolean
  source: string
  requests: RequestBlock[]
  responses: Array<(ResponseEntry & { stale: boolean }) | undefined>
  selected: number
  responseFor: number | null
  running: boolean
  result: HttpResult | null
  requestPreview: { text: string; environment: string; variables?: RequestVariableMap } | null
  message: string
  handlerMessage: string
  handlerOutput: HandlerOutput | null
  globalsMessage: string
  copyStatus: 'idle' | 'copying' | 'copied' | 'error'
  wrapLines: boolean
  responseId: string | null
  responseTitle: string
  responseNoLog: boolean
  completedAt: number | null
  stale: boolean
  historyReady: boolean
  historyBusy: boolean
  historyMessage: string
  runHistoryMessage: string
  workspaceHistoryVisible: boolean
  workspaceHistoryEntries: HistoryEntry[]
  workspaceHistorySelectedId: string | null
  workspaceHistoryDetail: HistoryDetail | null
  workspaceHistoryReady: boolean
  workspaceHistoryBusy: boolean
  workspaceHistoryClearing: boolean
  workspaceHistoryMessage: string
  historyComparison: HistoryComparison | null
  environments: string[]
  environment: string
  environmentBusy: boolean
  environmentStatus: string
  environmentOptions: EnvironmentOption[]
  environmentRoot: string
  environmentDiscovery: EnvironmentDiscovery | null
  environmentError: boolean
  environmentPreferenceMessage: string
  environmentPreferenceBusy: boolean
  environmentPreferenceError: boolean
  workspaceScopeKey: string
}

type Run = (
  source: string, signal: AbortSignal, scope?: EnvironmentScope, environment?: string,
  variables?: RequestVariableMap, preRequestContext?: PreRequestContext
) => Promise<HttpResult | HttpRunOutput>
const snapshotKey = (saved: Pick<ResponseSnapshot, 'requestHash' | 'completedAt' | 'index' | 'title' | 'cardHash'>) =>
  JSON.stringify([saved.cardHash, saved.requestHash, saved.completedAt, saved.index, saved.title])
const requestIdentity = (block: RequestBlock) =>
  block.preRequest?.identitySource ?? block.preparedSource ?? block.source

export function createController(
  document: Pick<EditorDocumentApi, 'onDidChange'>,
  run: Run,
  render: (state: EditorState) => void,
  writeClipboard?: (text: string) => Promise<void>,
  history?: ResponseHistory,
  projectEnvironments?: ProjectEnvironments,
  runHandler?: RunHandler,
  projectGlobals?: ProjectGlobals,
  projectPreferences?: EnvironmentPreferences,
  workspaceHistory?: WorkspaceHistory
) {
  let state: EditorState = {
    ready: false, readOnly: false, source: '', requests: [], responses: [],
    selected: 0, responseFor: null, running: false, result: null, requestPreview: null, message: 'Loading document…', handlerMessage: '', handlerOutput: null, globalsMessage: '', copyStatus: 'idle',
    wrapLines: true, responseId: null, responseTitle: '', responseNoLog: false, completedAt: null, stale: false,
    historyReady: !history, historyBusy: false, historyMessage: '', runHistoryMessage: '',
    workspaceHistoryVisible: false, workspaceHistoryEntries: [], workspaceHistorySelectedId: null,
    workspaceHistoryDetail: null, workspaceHistoryReady: !workspaceHistory,
    workspaceHistoryBusy: false, workspaceHistoryClearing: false, workspaceHistoryMessage: '', historyComparison: null,
    environments: [], environment: '', environmentBusy: false, environmentStatus: 'Finding project environments…',
    environmentOptions: [], environmentRoot: '', environmentDiscovery: null, environmentError: false, environmentPreferenceMessage: '',
    environmentPreferenceBusy: false, environmentPreferenceError: false, workspaceScopeKey: ''
  }
  let active: AbortController | undefined
  let generation = 0
  let disposed = false
  let workspaceHistoryGeneration = 0
  let workspaceHistoryAbort: AbortController | undefined
  let comparisonAbort: AbortController | undefined
  let restoration = Promise.resolve()
  let snapshot: ResponseSnapshot | null = null
  // Only associates this editor's volatile preview with its saved result.
  // Never reconstruct an old request from the current document/environment.
  const previews = new Map<string, NonNullable<EditorState['requestPreview']>>()
  const loaded = new Map<string, ResponseSnapshot>()
  const handlerMessages = new Map<string, string>()
  const handlerOutputs = new Map<string, HandlerOutput>()
  // A cache of the verified workspace session; never a document identity.
  // Without a project adapter, retain the isolated editor-only fallback.
  let globals: Variables = Object.create(null)
  type GlobalsContext = {
    scope: EnvironmentScope
    abort: AbortController
    pending?: Promise<boolean>
    dirty: boolean
    version: number
    snapshot?: GlobalSnapshot
  }
  let globalsContext: GlobalsContext | undefined
  let hashes: string[] = []
  let resolvedHashes: string[] = []
  let environments: EnvironmentCollection | null = null
  let environmentGeneration = 0
  let workspaceId: string | null | undefined
  let projectScope: EnvironmentScope | undefined
  let projectAbort: AbortController | undefined
  let projectLoading = Promise.resolve()
  let preferencePreparation: number | undefined
  const parse = (source: string, environment: string) => {
    const selectedEnvironment = environmentVariables(environments, environment)
    return parseRequests(source, { ...globals, ...selectedEnvironment }, selectedEnvironment, environment)
  }
  const publish = (patch: Partial<EditorState>) => {
    state = { ...state, ...patch }
    if (!disposed) render(state)
  }
  const sameScope = (left: EnvironmentScope | undefined, right: EnvironmentScope | undefined) =>
    left?.workspaceId === right?.workspaceId && left?.rootKey === right?.rootKey
  const cancelHistoryComparison = () => {
    comparisonAbort?.abort()
    comparisonAbort = undefined
  }
  const canCompareHistory = () => !disposed && state.workspaceHistoryVisible &&
    state.workspaceHistoryReady && !state.workspaceHistoryBusy && !state.workspaceHistoryClearing
  const closeUnavailableComparison = () => publish({
    historyComparison: null, workspaceHistorySelectedId: null, workspaceHistoryDetail: null,
    workspaceHistoryMessage: 'The selected history entry is no longer available. Choose another response.'
  })
  const loadHistoryComparison = async (id: string) => {
    const current = state.historyComparison
    if (!workspaceHistory || !projectScope || !canCompareHistory() || !current || current.matching ||
      id === current.comparisonId || (id && !entryPresent(comparisonCandidates(state.workspaceHistoryEntries, current), id))) return
    cancelHistoryComparison()
    if (!id) {
      publish({ historyComparison: { ...current, comparisonId: '', result: null, message: '' } })
      return
    }

    const scope = { ...projectScope }
    const abort = new AbortController()
    comparisonAbort = abort
    const loading = { ...current, comparisonId: id, result: null, message: 'Loading saved responses…' }
    const isCurrent = () => canCompareHistory() && comparisonAbort === abort && !abort.signal.aborted &&
      sameScope(projectScope, scope) && state.historyComparison?.baselineId === loading.baselineId &&
      state.historyComparison.comparisonId === id
    const finish = (result: HistoryComparison['result'], message = '') => {
      const active = state.historyComparison
      if (!active) return
      comparisonAbort = undefined
      publish({ historyComparison: { ...active, comparisonId: result ? id : '', result, message } })
    }
    const read = async (entryId: string) => {
      const detail = await workspaceHistory.get(scope, entryId, abort.signal)
      return detail?.id === entryId ? comparedResponse(detail) : null
    }

    publish({ historyComparison: loading })
    try {
      if (!isCurrent()) return
      // Revalidate both captures without retaining their Request or handler output.
      const baseline = await read(loading.baselineId)
      if (!isCurrent()) return
      if (!baseline) {
        comparisonAbort = undefined
        return closeUnavailableComparison()
      }
      const comparison = await read(id)
      if (!isCurrent()) return
      if (!comparison) return finish(null, 'That response is no longer available. Choose another response.')
      finish({ baseline, comparison })
    } catch {
      if (isCurrent()) finish(null, 'Could not load the saved responses. Choose a response to try again.')
    }
  }
  const findHistoryComparisonMatches = async (preferredId = '', preselect = true) => {
    const current = state.historyComparison
    if (!workspaceHistory || !projectScope || !canCompareHistory() || !current) return
    const anchor = state.workspaceHistoryEntries.find((entry) => entry.id === current.baselineId)
    if (!anchor) return closeUnavailableComparison()
    cancelHistoryComparison()
    const scope = { ...projectScope }
    const abort = new AbortController()
    comparisonAbort = abort
    const matching: HistoryComparison = {
      ...current, showAll: false, matching: true, sameEndpointIds: [], comparisonId: '', result: null, message: 'Finding saved runs for this endpoint…'
    }
    const isCurrent = () => canCompareHistory() && comparisonAbort === abort && !abort.signal.aborted &&
      sameScope(projectScope, scope) && state.historyComparison === matching

    publish({ historyComparison: matching })
    try {
      const ids = await workspaceHistory.sameEndpoint(scope, anchor.id, abort.signal)
      if (!isCurrent()) return
      comparisonAbort = undefined
      if (!ids) return closeUnavailableComparison()
      const ready: HistoryComparison = {
        ...matching, matching: false, sameEndpointIds: ids,
        message: !preferredId && !preselect ? current.message : ''
      }
      const candidates = comparisonCandidates(state.workspaceHistoryEntries, ready)
      const target = candidates.find((entry) => entry.id === preferredId) ??
        (preselect ? closestEarlierEntry(anchor, candidates) : undefined)
      publish({ historyComparison: ready })
      if (target) await loadHistoryComparison(target.id)
    } catch {
      if (isCurrent()) {
        comparisonAbort = undefined
        publish({ historyComparison: { ...matching, matching: false, message: 'Could not find runs for this endpoint. Use Show all to choose a response.' } })
      }
    }
  }
  const resetWorkspaceHistory = (message = '', ready = !workspaceHistory) => {
    workspaceHistoryGeneration++
    workspaceHistoryAbort?.abort()
    workspaceHistoryAbort = undefined
    cancelHistoryComparison()
    publish({
      workspaceHistoryEntries: [], workspaceHistorySelectedId: null, workspaceHistoryDetail: null,
      workspaceHistoryReady: ready, workspaceHistoryBusy: false,
      workspaceHistoryClearing: false,
      workspaceHistoryMessage: workspaceHistory ? message : '', historyComparison: null
    })
  }
  const refreshWorkspaceHistory = async () => {
    if (!workspaceHistory || disposed) return
    const scope = projectScope ? { ...projectScope } : undefined
    if (!scope) {
      resetWorkspaceHistory('History is unavailable without a verified workspace.', true)
      return
    }
    const own = ++workspaceHistoryGeneration
    workspaceHistoryAbort?.abort()
    const abort = new AbortController()
    workspaceHistoryAbort = abort
    const preselect = state.historyComparison?.matching ?? false
    cancelHistoryComparison()
    publish({
      workspaceHistoryReady: false, workspaceHistoryBusy: true, workspaceHistoryMessage: 'Loading history…',
      ...(state.historyComparison ? { historyComparison: { ...state.historyComparison, matching: false, result: null, message: '' } } : {})
    })
    let resume: HistoryComparison | null = null
    let preferredId = ''
    try {
      const entries = await workspaceHistory.list(scope, abort.signal)
      if (disposed || abort.signal.aborted || own !== workspaceHistoryGeneration || !sameScope(projectScope, scope)) return
      const selectedId = state.workspaceHistorySelectedId && entries.some((entry) => entry.id === state.workspaceHistorySelectedId)
        ? state.workspaceHistorySelectedId : null
      const comparison = state.historyComparison
      if (comparison && selectedId === comparison.baselineId) {
        const targetRemoved = comparison.comparisonId && !entryPresent(entries, comparison.comparisonId)
        preferredId = targetRemoved ? '' : comparison.comparisonId
        resume = { ...comparison, comparisonId: '', message: targetRemoved ? 'That response is no longer available. Choose another response.' : '' }
      }
      publish({
        workspaceHistoryEntries: entries, workspaceHistorySelectedId: selectedId,
        workspaceHistoryDetail: selectedId ? state.workspaceHistoryDetail : null,
        workspaceHistoryReady: true, workspaceHistoryMessage: comparison && !resume
          ? 'The selected history entry is no longer available. Choose another response.'
          : entries.length ? '' : 'No saved requests yet.',
        historyComparison: resume
      })
    } catch {
      if (disposed || abort.signal.aborted || own !== workspaceHistoryGeneration || !sameScope(projectScope, scope)) return
      publish({
        workspaceHistoryEntries: [], workspaceHistorySelectedId: null, workspaceHistoryDetail: null,
        workspaceHistoryReady: true, workspaceHistoryMessage: 'Could not load history. Check plugin storage approval in Orca.',
        historyComparison: null
      })
    } finally {
      if (own === workspaceHistoryGeneration && !disposed) {
        workspaceHistoryAbort = undefined
        publish({ workspaceHistoryBusy: false })
      }
    }
    if (resume && state.historyComparison === resume) {
      if (resume.showAll) await loadHistoryComparison(preferredId)
      else await findHistoryComparisonMatches(preferredId, preselect && !resume.message)
    }
  }
  const invalidate = () => {
    generation++
    active?.abort()
    active = undefined
  }
  const responsePatch = (saved: ResponseSnapshot | null): Partial<EditorState> => {
    const index = saved ? state.responses.findIndex((entry) => entry && entryKey(entry) === entryKey(saved)) : -1
    return {
      result: saved?.result ?? null,
      requestPreview: saved ? previews.get(snapshotKey(saved)) ?? null : null,
      responseFor: index >= 0 ? index : saved?.index ?? null,
      responseTitle: saved?.title ?? '',
      responseNoLog: saved?.noLog === true,
      completedAt: saved?.completedAt ?? null,
      stale: Boolean(saved && (index < 0 || state.responses[index]?.stale)),
      handlerMessage: saved ? handlerMessages.get(snapshotKey(saved)) ?? '' : '',
      handlerOutput: saved ? handlerOutputs.get(snapshotKey(saved)) ?? null : null,
      copyStatus: 'idle'
    }
  }
  const mapEntries = (entries: ResponseEntry[], requests: RequestBlock[], cardHashes: string[], requestHashes: string[]) => {
    const responses: EditorState['responses'] = requests.map(() => undefined)
    for (const entry of entries) {
      const index = entry.cardHash ? cardHashes.indexOf(entry.cardHash) : entry.index
      const block = requests[index]
      if (!block) continue
      const matches = !block.error && requestHashes[index] === entry.requestHash
      // Legacy entries have no unresolved identity: only an exact source match is safe.
      if (entry.cardHash || matches) responses[index] = { ...entry, stale: !matches }
    }
    return responses
  }
  const retain = (record: ResponseRecord) => {
    const keys = new Set(record.entries.map(snapshotKey))
    for (const key of loaded.keys()) if (!keys.has(key)) loaded.delete(key)
    for (const key of previews.keys()) if (!keys.has(key)) previews.delete(key)
    for (const key of handlerMessages.keys()) if (!keys.has(key)) handlerMessages.delete(key)
    for (const key of handlerOutputs.keys()) if (!keys.has(key)) handlerOutputs.delete(key)
  }
  const replaceGlobals = (variables: Variables) => {
    const changed = Object.keys(globals).length !== Object.keys(variables).length ||
      Object.entries(variables).some(([name, value]) => globals[name] !== value)
    globals = { ...variables }
    if (!changed) return
    const requests = parse(state.source, state.environment)
    const responses = state.responses.map((entry, index) => {
      const before = state.requests[index]
      const after = requests[index]
      if (!entry || (!before || !after || requestIdentity(before) === requestIdentity(after)) && before?.error === after?.error) return entry
      resolvedHashes[index] = ''
      return { ...entry, stale: true }
    })
    const current = snapshot && responses.find((entry) => entry && snapshotKey(entry) === snapshotKey(snapshot!))
    publish({ requests, responses, ...(current ? { stale: current.stale } : {}) })
  }
  const resetGlobalsContext = (scope?: EnvironmentScope) => {
    globalsContext?.abort.abort()
    globalsContext = scope && projectGlobals
      ? { scope: { ...scope }, abort: new AbortController(), dirty: false, version: 0 }
      : undefined
    globals = Object.create(null)
  }
  const applyGlobals = (context: GlobalsContext, saved: GlobalSnapshot) => {
    if (globalsContext !== context || disposed || context.abort.signal.aborted) return
    if (!validGlobalSnapshot(saved)) throw new Error('Invalid project variable snapshot.')
    if (context.snapshot?.epoch === saved.epoch && context.snapshot.revision > saved.revision) return
    context.snapshot = saved
    replaceGlobals(saved.variables)
    publish({ globalsMessage: '' })
  }
  const syncGlobals = (context = globalsContext): Promise<boolean> => {
    if (!context || !projectGlobals) return Promise.resolve(true)
    context.dirty = true
    if (context.pending) return context.pending
    context.pending = (async () => {
      let success = true
      // Coalesce invalidation events arriving during a read. This loops only
      // when explicitly invalidated, never on a timer or by polling.
      while (context.dirty && globalsContext === context && !disposed) {
        context.dirty = false
        const version = context.version
        try {
          const saved = await projectGlobals.read(context.scope, context.abort.signal)
          if (version === context.version) applyGlobals(context, saved)
        } catch {
          if (globalsContext === context && !disposed && !context.abort.signal.aborted) {
            replaceGlobals({})
            publish({ globalsMessage: 'Could not refresh project variables. Use Reload before running.' })
          }
          success = false
        }
      }
      return success && globalsContext === context && !disposed
    })().finally(() => {
      context.pending = undefined
      if (context.dirty && globalsContext === context && !disposed) void syncGlobals(context)
    })
    return context.pending
  }
  const restore = async (ownGeneration: number, id: string | null, identityError: string) => {
    if (!history) return
    try {
      const record = await history.read(id)
      if (generation !== ownGeneration || disposed) return
      const requests = state.requests
      const sources = [...cardSources(requests), ...requests.map(requestIdentity)]
      const fingerprints: string[] = []
      let batch: string[] = []
      let batchBytes = 0
      const flush = async () => {
        if (!batch.length) return
        fingerprints.push(...await history.identify(batch))
        batch = []
        batchBytes = 0
      }
      // Batch hashes, not one bridge call per card/result; large documents must
      // respect message limits without exhausting the host's request budget.
      for (const source of sources) {
        if (generation !== ownGeneration || disposed) return
        const size = new TextEncoder().encode(JSON.stringify(source)).length
        const bounded = size <= 480 * 1024 ? source : ''
        if (batchBytes + Math.min(size, 480 * 1024) > 480 * 1024 || batch.length >= 128) await flush()
        batch.push(bounded)
        batchBytes += bounded ? size : 2
      }
      await flush()
      const cardHashes = fingerprints.slice(0, requests.length)
      const requestHashes = fingerprints.slice(requests.length)
      const responses = mapEntries(record.entries, requests, cardHashes, requestHashes)
      if (generation !== ownGeneration || disposed) return
      if (state.requests !== requests) {
        // Another editor may have updated project globals while hashes were
        // crossing the bridge. Re-evaluate staleness against the current inputs.
        restoration = restore(ownGeneration, id, identityError)
        await restoration
        return
      }
      hashes = cardHashes
      resolvedHashes = requestHashes
      retain(record)
      const saved = snapshot && responses.some((entry) => entry && snapshotKey(entry) === snapshotKey(snapshot!))
        ? snapshot : record.snapshot
      snapshot = saved
      if (saved) loaded.set(snapshotKey(saved), saved)
      state = { ...state, responses }
      publish({
        ...responsePatch(saved),
        responses,
        ...(saved && responses.some((entry) => entry && entryKey(entry) === entryKey(saved))
          ? { selected: responses.findIndex((entry) => entry && entryKey(entry) === entryKey(saved)) } : {}),
        historyReady: true,
        historyMessage: identityError || (record.storageError ? 'Response storage could not be fully updated.' : ''),
        ...(saved && !state.readOnly ? { message: saved.result.ok ? '' : saved.result.message } : {})
      })
    } catch {
      if (generation === ownGeneration && !disposed) {
        publish({ historyReady: true, historyMessage: 'Could not restore responses. Check the plugin storage approval in Orca.' })
      }
    }
  }
  const refreshEnvironment = (environment: string, status: string) => {
    invalidate()
    if (!globalsContext) globals = Object.create(null)
    const requests = parse(state.source, environment)
    publish({
      requests, environment, environments: environments?.names ?? [], environmentStatus: status,
      environmentOptions: environments?.options ?? environments?.names.map((name) => ({ id: name, name, group: 'For File' as const, directory: '.' })) ?? [],
      environmentBusy: false, running: false, copyStatus: 'idle', stale: Boolean(state.result),
      ...(state.running ? { requestPreview: null } : {}),
      historyReady: !history, message: state.readOnly ? 'Execution is disabled for read-only documents.' : '',
      runHistoryMessage: ''
    })
    restoration = restore(generation, null, '')
  }
  const preferenceMessage = (view: PreferenceView) => view.error || (view.busy
    ? 'Saving or refreshing the workspace environment…'
    : view.selection && !environments?.names.includes(view.selection)
      ? `The workspace environment "${environmentName(view.selection)}" is unavailable for this file. Select another environment or use No environment. The shared preference has not been removed.`
      : 'Environment selection is shared across this workspace.')
  const preferences = projectPreferences && createPreferenceSession(projectPreferences, (view) => {
    if (disposed || !projectScope) return
    const preparing = preferencePreparation === generation
    if (!state.environmentBusy) {
      if (state.environment !== view.selection) {
        refreshEnvironment(view.selection, state.environmentStatus)
        if (preparing) publish({ message: 'The workspace environment changed. Review it and press Run again.' })
      } else if (view.busy && state.running && !preparing) {
        invalidate()
        publish({ running: false, requestPreview: null })
      }
    }
    publish({
      environmentPreferenceBusy: view.busy, environmentPreferenceError: Boolean(view.error),
      environmentPreferenceMessage: preferenceMessage(view)
    })
  })
  const loadProject = async () => {
    if (!projectEnvironments || !state.ready || disposed || workspaceId === undefined) return
    const ownLoad = ++environmentGeneration
    projectAbort?.abort()
    const controller = new AbortController()
    projectAbort = controller
    const previous = state.environment
    environments = null
    projectScope = undefined
    preferences?.close()
    resetGlobalsContext()
    resetWorkspaceHistory(state.workspaceHistoryVisible ? 'Checking the active workspace…' : '')
    publish({
      environmentRoot: '', environmentDiscovery: null, environmentError: false, historyBusy: false,
      environmentPreferenceMessage: '', environmentPreferenceBusy: false, environmentPreferenceError: false
    })
    refreshEnvironment('', 'Finding environments in the active project…')
    const location = fileLocation(state.source)
    if (location.error) {
      publish({ workspaceScopeKey: '', environmentError: true, environmentStatus: location.error })
      if (state.workspaceHistoryVisible) void refreshWorkspaceHistory()
      return
    }
    if (!workspaceId) {
      publish({ workspaceScopeKey: '', environmentError: true, environmentStatus: 'No active project. Check the workspace:read approval in Orca.' })
      if (state.workspaceHistoryVisible) void refreshWorkspaceHistory()
      return
    }
    publish({ environmentBusy: true })
    const requestedWorkspace = workspaceId
    try {
      const result = await projectEnvironments.read(requestedWorkspace, location.filePath, controller.signal)
      if (disposed || environmentGeneration !== ownLoad) return
      if (!result.ok) {
        publish({ workspaceScopeKey: '', environmentRoot: result.root ?? '', environmentDiscovery: result.discovery ?? null, environmentError: true })
        refreshEnvironment('', result.message)
        if (state.workspaceHistoryVisible) void refreshWorkspaceHistory()
        return
      }
      if (result.scope.workspaceId !== requestedWorkspace) {
        publish({ workspaceScopeKey: '', environmentError: true })
        refreshEnvironment('', 'The active project changed. Use Reload to discover environments again.')
        if (state.workspaceHistoryVisible) void refreshWorkspaceHistory()
        return
      }
      environments = result.collection
      projectScope = result.scope
      resetGlobalsContext(result.scope)
      publish({ workspaceScopeKey: `${result.scope.workspaceId}:${result.scope.rootKey}` })
      if (state.workspaceHistoryVisible) void refreshWorkspaceHistory()
      await syncGlobals()
      if (disposed || environmentGeneration !== ownLoad) return
      const preference = preferences ? await preferences.open(result.scope) : undefined
      if (disposed || environmentGeneration !== ownLoad) return
      const selected = preference ? preference.selection : result.collection.names.includes(previous) ? previous : ''
      publish({
        environmentRoot: result.root, environmentDiscovery: environments.discovery ?? null,
        ...(preference ? {
          environmentPreferenceMessage: preferenceMessage(preference),
          environmentPreferenceBusy: preference.busy, environmentPreferenceError: Boolean(preference.error)
        } : {})
      })
      refreshEnvironment(selected, `${environments.description} · use Reload after editing JSON files.`)
    } catch {
      if (disposed || environmentGeneration !== ownLoad) return
      environments = null
      projectScope = undefined
      preferences?.close()
      resetGlobalsContext()
      publish({ workspaceScopeKey: '', environmentDiscovery: null, environmentError: true })
      refreshEnvironment('', 'Could not load project environments. Review workspace:read approval and use Reload.')
      if (state.workspaceHistoryVisible) void refreshWorkspaceHistory()
    }
  }
  const reloadProject = () => {
    projectLoading = loadProject()
    return projectLoading
  }
  const subscription = document.onDidChange((doc) => {
    if (disposed) return
    if (doc.content.kind !== 'text') {
      invalidate()
      environmentGeneration++
      projectAbort?.abort()
      projectScope = undefined
      environments = null
      preferences?.close()
      resetGlobalsContext()
      resetWorkspaceHistory('History is unavailable without a verified workspace.', true)
      snapshot = null
      previews.clear()
      loaded.clear()
      handlerMessages.clear()
      handlerOutputs.clear()
      publish({ ...responsePatch(null), ready: false, source: '', requests: [], responses: [], running: false, responseId: null, historyReady: !history, historyBusy: false, environment: '', environments: [], environmentOptions: [], environmentRoot: '', environmentDiscovery: null, environmentError: false, environmentBusy: false, environmentPreferenceMessage: '', environmentPreferenceBusy: false, environmentPreferenceError: false, workspaceScopeKey: '', environmentStatus: 'No environment files loaded.', message: 'Only text .http documents are supported.' })
      return
    }
    const source = doc.content.text
    if (state.ready && source === state.source && doc.readOnly === state.readOnly) return
    const interruptedImport = state.environmentBusy
    const firstDocument = !state.ready
    const beforeLocation = fileLocation(state.source)
    const afterLocation = fileLocation(source)
    const locationChanged = beforeLocation.filePath !== afterLocation.filePath || beforeLocation.error !== afterLocation.error
    invalidate()
    if (source !== state.source && !globalsContext) globals = Object.create(null)
    environmentGeneration++
    if (locationChanged && projectEnvironments) {
      projectAbort?.abort()
      environments = null
      projectScope = undefined
      preferences?.close()
      resetGlobalsContext()
      publish({ environmentDiscovery: null, environmentRoot: '', environmentError: false })
    }
    if (!history) {
      previews.clear()
      loaded.clear()
      handlerMessages.clear()
      handlerOutputs.clear()
      hashes = []
      resolvedHashes = []
    }
    const environment = state.environment
    const requests = parse(source, environment)
    const retained = history ? snapshot : null
    snapshot = retained
    publish({
      ...responsePatch(retained),
      ready: true,
      environment, environments: environments?.names ?? [], environmentBusy: false,
      environmentOptions: environments?.options ?? environments?.names.map((name) => ({ id: name, name, group: 'For File' as const, directory: '.' })) ?? [],
      ...(interruptedImport ? { environmentStatus: 'Document changed while loading. Use Reload to load environment files again.' } : {}),
      readOnly: doc.readOnly,
      source,
      requests,
      responses: [],
      selected: Math.min(state.selected, Math.max(0, requests.length - 1)),
      running: false,
      responseId: null,
      historyReady: !history,
      historyBusy: false,
      historyMessage: '',
      runHistoryMessage: '',
      stale: Boolean(retained),
      message: doc.readOnly
        ? 'Execution is disabled for read-only documents.'
        : requests.length ? '' : 'No requests found. Add a request in Source.'
    })
    restoration = restore(generation, null, '')
    if (firstDocument || interruptedImport || locationChanged) void reloadProject()
  })
  const globalsSubscription = projectGlobals?.onDidChange((change) => {
    const context = globalsContext
    if (disposed || !context || change.scope?.workspaceId !== context.scope.workspaceId || change.scope.rootKey !== context.scope.rootKey) return
    if (change.epoch !== context.snapshot?.epoch || change.revision > (context.snapshot?.revision ?? -1)) void syncGlobals(context)
  })
  const projectSubscription = projectEnvironments?.onDidChange((id) => {
    if (disposed || id === workspaceId) return
    workspaceId = id
    publish({ environment: '', workspaceScopeKey: '' })
    void reloadProject()
  })
  return {
    get state() { return state },
    async settled() {
      let loading: Promise<void>
      do {
        loading = projectLoading
        await loading
        await preferences?.settled()
        await globalsContext?.pending
        await restoration
      } while (loading !== projectLoading)
    },
    toggleWorkspaceHistory() {
      if (disposed || !workspaceHistory) return Promise.resolve()
      const visible = !state.workspaceHistoryVisible
      if (!visible) cancelHistoryComparison()
      publish({ workspaceHistoryVisible: visible, historyComparison: null })
      if (visible) {
        return refreshWorkspaceHistory()
      } else {
        workspaceHistoryGeneration++
        workspaceHistoryAbort?.abort()
        workspaceHistoryAbort = undefined
        publish({ workspaceHistoryBusy: false, workspaceHistoryClearing: false })
        return Promise.resolve()
      }
    },
    async selectWorkspaceHistory(id: string) {
      if (disposed || !workspaceHistory || state.historyComparison || state.workspaceHistoryBusy || state.workspaceHistoryClearing ||
        !state.workspaceHistoryEntries.some((entry) => entry.id === id)) return
      const scope = projectScope ? { ...projectScope } : undefined
      if (!scope) {
        resetWorkspaceHistory('History is unavailable without a verified workspace.', true)
        return
      }
      const own = ++workspaceHistoryGeneration
      workspaceHistoryAbort?.abort()
      const abort = new AbortController()
      workspaceHistoryAbort = abort
      publish({ workspaceHistorySelectedId: id, workspaceHistoryDetail: null, workspaceHistoryBusy: true, workspaceHistoryMessage: 'Loading request…' })
      try {
        const detail = await workspaceHistory.get(scope, id, abort.signal)
        if (disposed || abort.signal.aborted || own !== workspaceHistoryGeneration ||
          !sameScope(projectScope, scope) || state.workspaceHistorySelectedId !== id) return
        publish({
          workspaceHistoryDetail: detail,
          workspaceHistoryMessage: detail ? '' : 'History entry is no longer available. Refresh the list.'
        })
      } catch {
        if (disposed || abort.signal.aborted || own !== workspaceHistoryGeneration || !sameScope(projectScope, scope)) return
        publish({ workspaceHistoryDetail: null, workspaceHistoryMessage: 'Could not load this history entry.' })
      } finally {
        if (own === workspaceHistoryGeneration && !disposed) {
          workspaceHistoryAbort = undefined
          publish({ workspaceHistoryBusy: false })
        }
      }
    },
    async openHistoryComparison() {
      const anchor = state.workspaceHistorySelectedId
      if (!workspaceHistory || !projectScope || !canCompareHistory() || !anchor ||
        state.workspaceHistoryDetail?.id !== anchor || state.historyComparison || state.workspaceHistoryEntries.length < 2) return
      publish({ historyComparison: newHistoryComparison(anchor) })
      await findHistoryComparisonMatches()
    },
    closeHistoryComparison() {
      if (disposed || !state.historyComparison) return
      cancelHistoryComparison()
      publish({ historyComparison: null })
    },
    chooseHistoryComparisonEntry: loadHistoryComparison,
    async setHistoryComparisonShowAll(showAll: boolean) {
      const current = state.historyComparison
      if (!canCompareHistory() || !current || current.showAll === showAll) return
      if (!showAll) return findHistoryComparisonMatches(current.comparisonId)
      if (current.matching) cancelHistoryComparison()
      publish({ historyComparison: {
        ...current, showAll: true, matching: false, message: current.comparisonId ? current.message : ''
      } })
    },
    async clearWorkspaceHistory() {
      if (disposed || !workspaceHistory || !projectScope || state.running || state.workspaceHistoryBusy ||
        state.workspaceHistoryClearing) return
      const scope = { ...projectScope }
      const own = ++workspaceHistoryGeneration
      workspaceHistoryAbort?.abort()
      const abort = new AbortController()
      workspaceHistoryAbort = abort
      cancelHistoryComparison()
      publish({
        workspaceHistoryClearing: true, workspaceHistoryBusy: true, workspaceHistoryMessage: 'Clearing history…',
        historyComparison: null
      })
      try {
        const result = await workspaceHistory.clear(scope, abort.signal)
        if (disposed || abort.signal.aborted || own !== workspaceHistoryGeneration || !sameScope(projectScope, scope)) return
        publish({
          workspaceHistoryEntries: [], workspaceHistorySelectedId: null, workspaceHistoryDetail: null, historyComparison: null,
          workspaceHistoryReady: true, workspaceHistoryMessage: result.cleanupIncomplete
            ? 'History was cleared from the list, but some stored data could not be deleted.'
            : result.cleared ? 'History cleared.' : 'History is already empty.'
        })
      } catch {
        if (disposed || abort.signal.aborted || own !== workspaceHistoryGeneration || !sameScope(projectScope, scope)) return
        publish({ workspaceHistoryMessage: 'Could not clear history. It has not been removed.' })
      } finally {
        if (own === workspaceHistoryGeneration && !disposed) {
          workspaceHistoryAbort = undefined
          publish({ workspaceHistoryBusy: false, workspaceHistoryClearing: false })
        }
      }
    },
    reloadEnvironments() {
      if (disposed || state.historyBusy) return Promise.resolve()
      return reloadProject()
    },
    async loadEnvironments(files: readonly EnvironmentFile[]) {
      if (projectEnvironments || disposed || !state.ready || state.historyBusy || !files.length) return
      const ownLoad = ++environmentGeneration
      environments = null
      refreshEnvironment('', 'Reading selected environment files…')
      publish({ environmentBusy: true })
      try {
        const loaded = await readEnvironmentFiles(files)
        if (disposed || environmentGeneration !== ownLoad) return
        environments = loaded
        refreshEnvironment('', `${loaded.description} · memory only. Select an environment. Each load replaces both files.`)
      } catch (error) {
        if (disposed || environmentGeneration !== ownLoad) return
        // The loader only exposes fixed validation messages, never file values.
        refreshEnvironment('', error instanceof Error ? error.message : 'Could not load environment files.')
      }
    },
    setEnvironment(name: string) {
      if (disposed || !state.ready || state.historyBusy || state.environmentBusy || (name === state.environment && !state.environmentPreferenceError) ||
        name !== '' && !environments?.names.includes(name)) return
      if (preferences && projectScope) preferences.set(name)
      else refreshEnvironment(name, `${environments?.description ?? 'No files loaded'} · configuration values stay in memory. Use Reload after editing JSON files.`)
    },
    unloadEnvironments() {
      if (disposed || !state.ready || state.historyBusy) return
      environmentGeneration++
      environments = null
      refreshEnvironment('', 'Environment files unloaded. Values were not saved.')
    },
    toggleWrap() {
      if (!disposed) publish({ wrapLines: !state.wrapLines })
    },
    async select(index: number) {
      if (disposed || !state.historyReady || state.historyBusy || !Number.isInteger(index) || !state.requests[index]) return
      invalidate()
      const ownGeneration = generation
      const entry = state.responses[index]
      const saved = entry ? loaded.get(snapshotKey(entry)) : undefined
      snapshot = saved ?? null
      publish({
        ...responsePatch(snapshot), selected: index, running: false,
        message: saved?.result.ok === false ? saved.result.message : '', runHistoryMessage: ''
      })
      if (!entry || saved || !history) return
      publish({ historyBusy: true, message: 'Loading saved response…' })
      try {
        const restored = await history.get(state.responseId, entryKey(entry))
        if (generation !== ownGeneration || disposed) return
        // Another frame may have replaced or purged the result since the list was read.
        if (!restored || snapshotKey(restored) !== snapshotKey(entry)) {
          restoration = restore(ownGeneration, null, '')
          await restoration
          if (generation === ownGeneration && !disposed) publish({ message: 'Saved responses changed. Select the request again.' })
          return
        }
        snapshot = restored
        loaded.set(snapshotKey(restored), restored)
        publish({ ...responsePatch(restored), message: restored.result.ok ? '' : restored.result.message })
      } catch {
        if (generation === ownGeneration && !disposed) publish({ message: 'Could not load this saved response.' })
      } finally {
        if (generation === ownGeneration && !disposed) publish({ historyBusy: false })
      }
    },
    async run(index = state.selected) {
      if (disposed || state.running || !state.ready || state.readOnly || !state.historyReady || state.historyBusy || state.environmentBusy || !Number.isInteger(index)) return
      if (preferences && projectScope) {
        const preparation = ++generation
        preferencePreparation = preparation
        publish({ running: true, message: 'Refreshing workspace environment…', runHistoryMessage: '' })
        const success = await preferences.refresh()
        if (preferencePreparation === preparation) preferencePreparation = undefined
        if (disposed || generation !== preparation) return
        publish({ running: false, message: success ? '' : state.environmentPreferenceMessage })
        if (!success || state.environmentPreferenceError) return
      }
      if (state.environment && !state.environments.includes(state.environment)) {
        publish({ message: state.environmentPreferenceMessage })
        return
      }
      if (globalsContext) {
        const preparation = ++generation
        active = new AbortController()
        publish({ running: true, message: 'Refreshing project variables…' })
        const success = await syncGlobals()
        if (disposed || generation !== preparation) return
        active = undefined
        publish({ running: false, message: success ? '' : 'Could not refresh project variables. Use Reload before running.' })
        if (!success) return
      }
      const block = state.requests[index]
      if (!block) return
      if (block.error || !block.request) {
        publish({ message: block.error ?? 'Invalid request.' })
        return
      }
      const ownGeneration = ++generation
      const controller = new AbortController()
      active = controller
      snapshot = null
      const id = state.responseId
      const globalContext = globalsContext
      const option = state.environmentOptions.find((option) => option.id === state.environment)
      const isPreRequest = block.preRequest !== undefined
      const environmentLabel = option ? `${option.name}${option.group === 'From Whole Project' ? ` — ${option.directory}` : ''}` : 'No environment'
      const requestPreview = {
        text: requestText(block.request),
        environment: environmentLabel,
        ...(block.requestVariables ? { variables: block.requestVariables } : {})
      }
      publish({
        ...responsePatch(null), requestPreview: isPreRequest ? null : requestPreview, selected: index, responseFor: index,
        responseTitle: block.title, running: true, message: 'Sending request…', runHistoryMessage: ''
      })
      try {
        const preparedSource = isPreRequest ? block.source : block.preparedSource ?? block.source
        const identitySource = requestIdentity(block)
        const runScope = projectScope ? { ...projectScope } : undefined
        const preRequestContext: PreRequestContext | undefined = block.preRequest ? {
          globals: { ...globals },
          file: { ...block.preRequest.fileVariables },
          environment: {
            public: { ...(environments?.public[state.environment] ?? {}) },
            private: { ...(environments?.private[state.environment] ?? {}) }
          }
        } : undefined
        const output = await run(
          preparedSource, controller.signal, runScope, option?.name, block.requestVariables, preRequestContext
        )
        if (generation !== ownGeneration || disposed) return
        const result = 'result' in output ? output.result : output
        const runHistory = 'result' in output ? output.history : undefined
        const runHistoryId = 'result' in output ? output.historyId : undefined
        const deliveredRequest = 'result' in output ? output.request : undefined
        const deliveredVariables = 'result' in output ? output.requestVariables : undefined
        const capturedPreview = isPreRequest
          ? deliveredRequest ? {
            text: requestText(deliveredRequest), environment: environmentLabel,
            ...(deliveredVariables === undefined ? {} : { variables: deliveredVariables })
          } : null
          : requestPreview
        let handlerMessage = ''
        let handlerOutput: HandlerOutput | null = null
        if (result.ok && block.responseHandler !== undefined) {
          publish({ result, requestPreview: capturedPreview, message: 'Running response handler…' })
          try {
            const outcome = runHandler ? await runHandler({
              script: block.responseHandler, body: result.body, status: result.status, truncated: result.truncated
            }, controller.signal) : null
            if (generation !== ownGeneration || disposed) return
            if (outcome?.ok) {
              handlerOutput = outcome.output ?? null
              if (projectGlobals && globalContext && globalsContext === globalContext) {
                try {
                  const saved = await projectGlobals.write(globalContext.scope, outcome.variables, controller.signal)
                  if (generation !== ownGeneration || disposed) return
                  globalContext.version++
                  applyGlobals(globalContext, saved)
                } catch {
                  handlerMessage = 'Could not update project variables. Check the active project and variable limits.'
                }
              } else {
                const next = { ...globals, ...outcome.variables }
                if (!handlerVariablesFit(next)) handlerMessage = 'Response variables exceed their limits. No variables were updated.'
                else replaceGlobals(next)
              }
            } else handlerMessage = outcome?.message ?? 'The response handler runtime is unavailable. No variables were updated.'
          } catch {
            handlerMessage = 'The response handler runtime is unavailable. No variables were updated.'
          }
        }
        if (generation === ownGeneration && !disposed) {
          // HTTP has finished. Cancel must not pretend it can undo an accepted cache write.
          publish({
            running: false, historyBusy: Boolean(history), result, requestPreview: capturedPreview,
            completedAt: Date.now(), message: result.ok ? '' : result.message
          })
          let record: ResponseRecord | undefined
          let historyMessage = ''
          if (history) {
            try {
              record = await history.save(id, {
                index, title: block.title.slice(0, 512), source: identitySource,
                cardSource: cardSources(state.requests)[index],
                ...(hashes.length === state.requests.length && hashes.filter(Boolean).length === hashes.length ? { activeCards: hashes } : {}),
                result
              })
              if (record.storageError) historyMessage = 'The response is available in memory, but response storage could not be fully updated.'
            } catch {
              historyMessage = 'The response is available here, but could not be cached. Check the plugin storage approval in Orca.'
            }
          }
          if (generation !== ownGeneration || disposed) return
          snapshot = record?.snapshot ?? {
            index, title: block.title, requestHash: identitySource,
            cardHash: hashes[index] ?? cardSources(state.requests)[index], completedAt: Date.now(), result,
            ...(block.noLog ? { noLog: true as const } : {})
          }
          if (record?.snapshot?.cardHash) hashes[index] = record.snapshot.cardHash
          const current = state.requests[index]
          const stale = Boolean(current?.error || requestIdentity(current) !== identitySource)
          if (record?.snapshot) resolvedHashes[index] = stale ? '' : record.snapshot.requestHash
          loaded.set(snapshotKey(snapshot), snapshot)
          if (capturedPreview) previews.set(snapshotKey(snapshot), capturedPreview)
          else previews.delete(snapshotKey(snapshot))
          handlerMessages.set(snapshotKey(snapshot), handlerMessage)
          if (handlerOutput) handlerOutputs.set(snapshotKey(snapshot), handlerOutput)
          let responses = state.responses.slice()
          if (record) {
            retain(record)
            responses = mapEntries(record.entries, state.requests, hashes, resolvedHashes)
          } else {
            responses[index] = { ...snapshot, status: result.ok ? result.status : null, ...(!result.ok ? { code: result.code } : {}), stale }
            const oldest = responses.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
              .sort((a, b) => b.completedAt - a.completedAt).slice(64)
            const evicted = new Set(oldest)
            responses = responses.map((entry) => entry && evicted.has(entry) ? undefined : entry)
            retain({ snapshot, entries: responses.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry)) })
          }
          if (generation !== ownGeneration || disposed) return
          const runHistoryMessage = runHistory === 'excluded' ? 'This response was excluded from persistent History by @no-log.'
            : runHistory === 'unavailable' ? 'Persistent History was not saved because the workspace or storage is unavailable.'
            : runHistory === 'too_large' ? 'This response is available here but exceeds the persistent History storage limit.'
            : ''
          publish({
            responses,
            result, requestPreview: capturedPreview,
            responseNoLog: snapshot.noLog === true, completedAt: snapshot?.completedAt ?? Date.now(), message: result.ok ? '' : result.message,
            handlerMessage, handlerOutput, stale, historyMessage,
            runHistoryMessage,
            ...(runHistory === 'saved' ? { workspaceHistoryMessage: '' }
              : runHistory === 'excluded' ? { workspaceHistoryMessage: 'This request was excluded from history by @no-log.' }
              : runHistory === 'unavailable' ? { workspaceHistoryMessage: 'History was not saved because the workspace or storage is unavailable.' }
              : runHistory === 'too_large' ? { workspaceHistoryMessage: 'This response is available here but exceeds the history storage limit.' }
              : {})
          })
          if (runHistory === 'saved' && handlerOutput && runHistoryId && runScope && workspaceHistory) {
            let outputSaveMessage = ''
            try {
              const savedOutput = await workspaceHistory.saveHandlerOutput(
                runScope, runHistoryId, handlerOutput, new AbortController().signal
              )
              if (!savedOutput) outputSaveMessage = 'History was saved without the handler output.'
            } catch {
              outputSaveMessage = 'History was saved, but handler output could not be added.'
            }
            if (disposed) return
            const stillSameScope = sameScope(projectScope, runScope)
            if (stillSameScope && state.workspaceHistoryVisible) await refreshWorkspaceHistory()
            if (disposed || !sameScope(projectScope, runScope)) return
            if (outputSaveMessage && state.workspaceHistoryVisible) {
              publish({
                workspaceHistoryMessage: [state.workspaceHistoryMessage, outputSaveMessage].filter(Boolean).join(' ')
              })
            }
            if (outputSaveMessage && generation === ownGeneration) {
              publish({ runHistoryMessage: [runHistoryMessage, outputSaveMessage].filter(Boolean).join(' ') })
            }
          } else if (runHistory === 'saved' && state.workspaceHistoryVisible) {
            void refreshWorkspaceHistory()
          }
        }
      } catch {
        if (generation === ownGeneration && !disposed) {
          publish({ message: controller.signal.aborted ? 'Request cancelled.' : 'The worker is unavailable. Review the plugin approval in Orca and try again.' })
        }
      } finally {
        if (generation === ownGeneration && !disposed) {
          active = undefined
          publish({ running: false, historyBusy: false })
        }
      }
    },
    async clearResponse() {
      if (disposed || state.running || state.historyBusy || !state.historyReady || state.environmentBusy) return
      invalidate()
      const ownGeneration = generation
      const id = state.responseId
      publish({ historyBusy: true, copyStatus: 'idle' })
      try {
        if (history) await history.clear(id)
        if (generation === ownGeneration && !disposed) {
          snapshot = null
          previews.clear()
          loaded.clear()
          handlerMessages.clear()
          handlerOutputs.clear()
           publish({ ...responsePatch(null), responses: [], message: '', historyMessage: '' })
        }
      } catch {
        if (generation === ownGeneration && !disposed) publish({ historyMessage: 'Could not clear the saved response. It has not been removed.' })
      } finally {
        if (generation === ownGeneration && !disposed) publish({ historyBusy: false })
      }
    },
    async copy() {
      if (disposed || state.running || !state.result?.ok || state.copyStatus === 'copying' || !writeClipboard) return
      const result = state.result
      const ownGeneration = generation
      publish({ copyStatus: 'copying' })
      try {
        await writeClipboard(result.body)
        if (generation === ownGeneration && !disposed) publish({ copyStatus: 'copied' })
      } catch {
        if (generation === ownGeneration && !disposed) publish({ copyStatus: 'error' })
      }
    },
    cancel() {
      if (!state.running || disposed) return
      invalidate()
      publish({ running: false, result: null, requestPreview: null, message: 'Request cancelled.', copyStatus: 'idle' })
    },
    dispose() {
      disposed = true
      environmentGeneration++
      environments = null
      resetGlobalsContext()
      state = { ...state, requestPreview: null, historyComparison: null }
      previews.clear()
      loaded.clear()
      handlerMessages.clear()
      handlerOutputs.clear()
      projectScope = undefined
      preferences?.dispose()
      workspaceHistoryGeneration++
      workspaceHistoryAbort?.abort()
      cancelHistoryComparison()
      projectAbort?.abort()
      projectSubscription?.dispose()
      globalsSubscription?.dispose()
      invalidate()
      subscription.dispose()
    }
  }
}
