import { assert, mockEditorHost, test } from 'orca/testing'
import { createController, type EditorState } from './controller'
import type { WorkspaceHistory } from './http-history'
import type { ProjectEnvironments } from './project-environments'
import { environmentCollection, type EnvironmentScope } from '../src/http/environments'
import type { HistoryDetail, HistoryEntry } from '../src/http-history'
import type { HandlerOutput } from '../src/http/handler-contract'
import type { GlobalSnapshot } from '../src/http/global-contract'
import type { HttpResult } from '../src/http/transport'
import type { ProjectGlobals } from './project-globals'
import type { HttpRunOutput } from '../src/http/run-contract'
import { comparisonCandidates } from './history-comparison'

const firstScope: EnvironmentScope = { workspaceId: 'first', rootKey: 'a'.repeat(64) }
const secondScope: EnvironmentScope = { workspaceId: 'second', rootKey: 'b'.repeat(64) }
const firstEntry: HistoryEntry = {
  id: '00000000-0000-4000-8000-000000000001', completedAt: 1_800_000_000_000,
  method: 'GET', status: 200, truncated: false
}
const secondEntry: HistoryEntry = { ...firstEntry, id: '00000000-0000-4000-8000-000000000002', status: 404, completedAt: firstEntry.completedAt + 1 }
const detail: HistoryDetail = {
  id: firstEntry.id, completedAt: firstEntry.completedAt,
  request: { method: 'GET', url: 'https://example.test/users?token=FICTIONAL_SECRET', headers: [] },
  response: {
    ok: true, status: 200, statusText: 'OK', durationMs: 1, headers: [],
    body: '<script>not executed</script>', truncated: false
  }
}
const result: HttpResult = {
  ok: true, status: 200, statusText: 'OK', durationMs: 1, headers: [], body: 'current result', truncated: false
}

function projectAdapter(initial: EnvironmentScope = firstScope) {
  let active = initial
  const listeners = new Set<(workspaceId: string | null) => void>()
  const project: ProjectEnvironments = {
    async read(workspaceId) {
      const scope = workspaceId === active.workspaceId ? active : initial
      return {
        ok: true, scope, root: '/fixture',
        collection: environmentCollection({}, {}, false, false)
      }
    },
    onDidChange(listener) {
      listeners.add(listener)
      listener(active.workspaceId)
      return { dispose() { listeners.delete(listener) } }
    }
  }
  return {
    project,
    change(scope: EnvironmentScope) {
      active = scope
      for (const listener of listeners) listener(scope.workspaceId)
    }
  }
}

function historyAdapter(overrides: Partial<WorkspaceHistory> = {}) {
  const calls: string[] = []
  const savedOutputs: { scope: EnvironmentScope; id: string; output: HandlerOutput }[] = []
  const history: WorkspaceHistory = {
    async list(scope) {
      calls.push(`list:${scope.workspaceId}`)
      return [scope.workspaceId === firstScope.workspaceId ? firstEntry : secondEntry]
    },
    async get(scope, id) {
      calls.push(`get:${scope.workspaceId}:${id}`)
      return scope.workspaceId === firstScope.workspaceId && id === detail.id ? detail : null
    },
    async sameEndpoint() { return [] },
    async saveHandlerOutput(scope, id, output) {
      calls.push(`output:${scope.workspaceId}:${id}`)
      savedOutputs.push({ scope, id, output })
      return true
    },
    async clear(scope) {
      calls.push(`clear:${scope.workspaceId}`)
      return { cleared: 1, cleanupIncomplete: false }
    },
    ...overrides
  }
  return { history, calls, savedOutputs }
}

test('History is separate from card responses and inspects saved text without HTTP or document edits', async () => {
  const host = mockEditorHost({ text: 'GET https://current.test' })
  const project = projectAdapter()
  const persistent = historyAdapter()
  let requests = 0
  const controller = createController(
    host.orca.document!, async () => { requests++; return result }, () => {},
    undefined, undefined, project.project, undefined, undefined, undefined, persistent.history
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    const current = controller.state.result
    const cardResponses = controller.state.responses.slice()
    await controller.toggleWorkspaceHistory()
    assert.deepEqual(controller.state.workspaceHistoryEntries, [firstEntry])
    await controller.selectWorkspaceHistory(firstEntry.id)
    assert.deepEqual(controller.state.workspaceHistoryDetail, detail)
    assert.deepEqual(controller.state.result, current)
    assert.deepEqual(controller.state.responses, cardResponses)
    assert.equal(controller.state.responseFor, 0)
    await controller.toggleWorkspaceHistory()
    assert.equal(controller.state.workspaceHistoryVisible, false)
    assert.deepEqual(controller.state.result, current)
    assert.equal(controller.state.responseFor, 0)
    assert.deepEqual(controller.state.responses, cardResponses)
    assert.equal(requests, 1)
    assert.deepEqual(persistent.calls, [`list:${firstScope.workspaceId}`, `get:${firstScope.workspaceId}:${firstEntry.id}`])
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('History without a verified workspace exits loading and reports why it is unavailable', async () => {
  const host = mockEditorHost({ text: 'GET https://current.test' })
  const persistent = historyAdapter()
  const controller = createController(
    host.orca.document!, async () => result, () => {},
    undefined, undefined, undefined, undefined, undefined, undefined, persistent.history
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.toggleWorkspaceHistory()

    assert.equal(controller.state.workspaceHistoryReady, true)
    assert.equal(controller.state.workspaceHistoryBusy, false)
    assert.equal(controller.state.workspaceHistoryMessage, 'History is unavailable without a verified workspace.')
    assert.deepEqual(persistent.calls, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('History loads as soon as the workspace scope is verified without waiting for globals', async () => {
  const host = mockEditorHost({ text: 'GET https://current.test' })
  const project = projectAdapter()
  const persistent = historyAdapter()
  let releaseGlobals: ((snapshot: GlobalSnapshot) => void) | undefined
  let notifyGlobalRead!: () => void
  const globalReadStarted = new Promise<void>((resolve) => { notifyGlobalRead = resolve })
  let notifyHistoryReady!: () => void
  const historyReady = new Promise<void>((resolve) => { notifyHistoryReady = resolve })
  const globals: ProjectGlobals = {
    read: async () => {
      notifyGlobalRead()
      return new Promise<GlobalSnapshot>((resolve) => { releaseGlobals = resolve })
    },
    async write(_scope, variables) { return { epoch: 'fixture', revision: 0, variables } },
    onDidChange() { return { dispose() {} } }
  }
  const controller = createController(
    host.orca.document!, async () => result, (state) => {
      if (state.workspaceHistoryReady && state.workspaceHistoryEntries.length) notifyHistoryReady()
    },
    undefined, undefined, project.project, undefined, globals, undefined, persistent.history
  )
  try {
    await controller.toggleWorkspaceHistory()
    await host.orca.document!.get()
    await globalReadStarted
    assert.deepEqual(persistent.calls, [`list:${firstScope.workspaceId}`])
    await historyReady
    assert.deepEqual(controller.state.workspaceHistoryEntries, [firstEntry])
    assert.equal(controller.state.workspaceHistoryBusy, false)
    releaseGlobals!({ epoch: 'fixture', revision: 0, variables: {} })
    await controller.settled()
  } finally {
    releaseGlobals?.({ epoch: 'fixture', revision: 0, variables: {} })
    controller.dispose()
    host.dispose()
  }
})

test('workspace changes discard late list results and load only the newly verified scope', async () => {
  const host = mockEditorHost({ text: 'GET https://current.test' })
  const project = projectAdapter()
  let release!: (entries: HistoryEntry[]) => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const firstList = new Promise<HistoryEntry[]>((resolve) => { release = resolve })
  let secondListCalls = 0
  const persistent = historyAdapter({
    async list(scope) {
      if (scope.workspaceId === firstScope.workspaceId) {
        entered()
        return firstList
      }
      secondListCalls++
      return [secondEntry]
    }
  })
  const controller = createController(
    host.orca.document!, async () => result, () => {},
    undefined, undefined, project.project, undefined, undefined, undefined, persistent.history
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    const opening = controller.toggleWorkspaceHistory()
    await started
    project.change(secondScope)
    await controller.settled()
    release([firstEntry])
    await opening
    assert.deepEqual(controller.state.workspaceHistoryEntries, [secondEntry])
    assert.equal(controller.state.workspaceHistoryMessage, '')
    assert.equal(secondListCalls, 1)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('successful response handler output is added to the exact saved History entry', async () => {
  const source = 'GET https://current.test\n\n> {% client.test("response passed", () => client.assert(true)); console.log("Fixture output."); %}'
  const host = mockEditorHost({ text: source })
  const project = projectAdapter()
  const persistent = historyAdapter()
  const output: HandlerOutput = {
    tests: [{ name: 'response passed', status: 'passed' }],
    logs: ['Fixture output.'], truncated: false, stopped: false
  }
  const controller = createController(
    host.orca.document!,
    async () => ({ result, history: 'saved', historyId: firstEntry.id }),
    () => {},
    undefined, undefined, project.project,
    async () => ({ ok: true, variables: {}, output }),
    undefined, undefined, persistent.history
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    assert.deepEqual(persistent.savedOutputs, [{ scope: firstScope, id: firstEntry.id, output }])
    assert.equal(controller.state.handlerOutput, output)
    assert.equal(controller.state.runHistoryMessage, '')
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('handler output storage failures retain the response and show a fixed warning', async () => {
  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const started = new Promise<void>((resolve) => { entered = resolve })
  const host = mockEditorHost({
    text: 'GET https://current.test\n\n> {% client.test("response passed", () => {}); console.log("Fixture output."); %}'
  })
  const project = projectAdapter()
  const persistent = historyAdapter({
    async saveHandlerOutput() {
      entered()
      await gate
      throw new Error('FICTIONAL_PRIVATE_STORAGE_ERROR')
    }
  })
  const output: HandlerOutput = {
    tests: [{ name: 'response passed', status: 'passed' }],
    logs: ['Fixture output.'], truncated: false, stopped: false
  }
  const controller = createController(
    host.orca.document!,
    async () => ({ result, history: 'saved', historyId: firstEntry.id }),
    () => {},
    undefined, undefined, project.project,
    async () => ({ ok: true, variables: {}, output }),
    undefined, undefined, persistent.history
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    const running = controller.run()
    await started
    assert.deepEqual(controller.state.result, result)
    assert.equal(controller.state.handlerOutput, output)
    release()
    await running
    assert.deepEqual(controller.state.result, result)
    assert.equal(controller.state.handlerOutput, output)
    assert.equal(controller.state.runHistoryMessage, 'History was saved, but handler output could not be added.')
    assert.equal(controller.state.runHistoryMessage.includes('FICTIONAL_PRIVATE_STORAGE_ERROR'), false)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('explicit history clearing affects only the active scope and not card results', async () => {
  const host = mockEditorHost({ text: 'GET https://current.test' })
  const project = projectAdapter()
  const persistent = historyAdapter()
  const controller = createController(
    host.orca.document!, async () => result, () => {},
    undefined, undefined, project.project, undefined, undefined, undefined, persistent.history
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    const current = controller.state.result
    await controller.toggleWorkspaceHistory()
    await controller.selectWorkspaceHistory(firstEntry.id)
    await controller.clearWorkspaceHistory()
    assert.deepEqual(controller.state.workspaceHistoryEntries, [])
    assert.equal(controller.state.workspaceHistoryMessage, 'History cleared.')
    assert.deepEqual(controller.state.result, current)
    assert.deepEqual(persistent.calls, [
      `list:${firstScope.workspaceId}`,
      `get:${firstScope.workspaceId}:${firstEntry.id}`,
      `clear:${firstScope.workspaceId}`
    ])
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('an unverified workspace exposes no history and cannot clear another scope', async () => {
  const host = mockEditorHost({ text: 'GET https://current.test' })
  const project: ProjectEnvironments = {
    async read() { return { ok: false, message: 'No verified project.' } },
    onDidChange(listener) {
      listener(null)
      return { dispose() {} }
    }
  }
  const persistent = historyAdapter()
  const controller = createController(
    host.orca.document!, async () => result, () => {},
    undefined, undefined, project, undefined, undefined, undefined, persistent.history
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.toggleWorkspaceHistory()
    assert.equal(controller.state.workspaceHistoryMessage, 'History is unavailable without a verified workspace.')
    await controller.clearWorkspaceHistory()
    assert.deepEqual(persistent.calls, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('persistent History save warnings remain visible beside the immediate response', async () => {
  const host = mockEditorHost({ text: 'GET https://current.test' })
  const controller = createController(
    host.orca.document!,
    async () => ({ result, history: 'too_large' }),
    () => {}
  )
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    assert.deepEqual(controller.state.result, result)
    assert.equal(controller.state.runHistoryMessage,
      'This response is available here but exceeds the persistent History storage limit.')
  } finally {
    controller.dispose()
    host.dispose()
  }
})

const thirdEntry = { ...firstEntry, id: '00000000-0000-4000-8000-000000000003', completedAt: firstEntry.completedAt + 2 }
const newerEntry = { ...firstEntry, id: '00000000-0000-4000-8000-000000000004', completedAt: firstEntry.completedAt + 3 }
const unrelatedEntry = { ...firstEntry, id: '00000000-0000-4000-8000-000000000005', completedAt: firstEntry.completedAt + 4 }
const comparisonDetail = (id: string): HistoryDetail => ({
  ...detail, id, completedAt: [firstEntry, secondEntry, thirdEntry, newerEntry, unrelatedEntry]
    .find((entry) => entry.id === id)?.completedAt ?? detail.completedAt,
  response: {
    ...detail.response, status: id === secondEntry.id ? 404 : 200,
    statusText: id === secondEntry.id ? 'Not Found' : 'OK', body: id === secondEntry.id ? 'comparison' : 'baseline',
    headers: [['X-Fixture', 'not included in comparison']]
  },
  handlerOutput: { tests: [], logs: ['not included in comparison'], stopped: false, truncated: false }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}

async function comparisonSession(options: {
  list?: WorkspaceHistory['list']
  get?: WorkspaceHistory['get']
  sameEndpoint?: WorkspaceHistory['sameEndpoint']
  run?: () => Promise<HttpResult | HttpRunOutput>
  render?: (state: EditorState) => void
} = {}) {
  const host = mockEditorHost({ text: 'GET https://fixture.test' })
  const project = projectAdapter()
  const reads: { scope: EnvironmentScope; id: string; signal: AbortSignal }[] = []
  const lookups: typeof reads = []
  let runs = 0
  const persistent = historyAdapter({
    list: options.list ?? (async () => [firstEntry, secondEntry, thirdEntry]),
    async get(scope, id, signal) {
      reads.push({ scope, id, signal })
      return options.get ? options.get(scope, id, signal) : comparisonDetail(id)
    },
    async sameEndpoint(scope, id, signal) {
      lookups.push({ scope, id, signal })
      return options.sameEndpoint ? options.sameEndpoint(scope, id, signal) : []
    }
  })
  const controller = createController(host.orca.document!, async () => {
    runs++
    return options.run ? options.run() : result
  }, options.render ?? (() => {}), undefined, undefined, project.project, undefined, undefined, undefined, persistent.history)
  await host.orca.document!.get()
  await controller.settled()
  return {
    controller, project, reads, lookups, host, get runs() { return runs }, writes: persistent.calls,
    async open(anchor = thirdEntry) {
      await controller.selectWorkspaceHistory(anchor.id)
      return controller.openHistoryComparison()
    },
    dispose() { controller.dispose(); host.dispose() }
  }
}

test('History anchors the inspected entry and compares the closest earlier endpoint match automatically', async () => {
  const entries = [unrelatedEntry, newerEntry, thirdEntry, secondEntry, firstEntry]
  const fixture = await comparisonSession({
    list: async () => entries,
    sameEndpoint: async () => [firstEntry.id, newerEntry.id, secondEntry.id]
  })
  const { controller, reads, lookups } = fixture
  try {
    await controller.openHistoryComparison()
    assert.equal(controller.state.historyComparison, null)
    await controller.run()
    const originalResult = controller.state.result
    const originalCards = controller.state.responses.slice()
    await controller.toggleWorkspaceHistory()
    await controller.openHistoryComparison()
    assert.equal(controller.state.historyComparison, null)
    await controller.selectWorkspaceHistory(thirdEntry.id)
    const originalDetail = controller.state.workspaceHistoryDetail
    reads.length = 0

    await controller.openHistoryComparison()
    assert.deepEqual(lookups.map(({ scope, id }) => [scope, id]), [[firstScope, thirdEntry.id]])
    assert.equal(controller.state.historyComparison?.baselineId, thirdEntry.id)
    assert.equal(controller.state.historyComparison?.comparisonId, secondEntry.id)
    assert.deepEqual(comparisonCandidates(entries, controller.state.historyComparison!).map(({ id }) => id),
      [newerEntry.id, secondEntry.id, firstEntry.id])
    assert.deepEqual(reads.map(({ scope, id }) => [scope, id]), [[firstScope, thirdEntry.id], [firstScope, secondEntry.id]])
    assert.deepEqual(controller.state.historyComparison?.result, {
      baseline: { completedAt: thirdEntry.completedAt, status: 200, statusText: 'OK', durationMs: 1, body: 'baseline', truncated: false },
      comparison: { completedAt: secondEntry.completedAt, status: 404, statusText: 'Not Found', durationMs: 1, body: 'comparison', truncated: false }
    })
    await controller.chooseHistoryComparisonEntry(unrelatedEntry.id)
    await controller.chooseHistoryComparisonEntry(thirdEntry.id)
    await controller.chooseHistoryComparisonEntry('unknown')
    assert.equal(reads.length, 2)
    await controller.chooseHistoryComparisonEntry(firstEntry.id)
    assert.equal(controller.state.historyComparison?.comparisonId, firstEntry.id)
    assert.deepEqual(reads.slice(-2).map(({ id }) => id), [thirdEntry.id, firstEntry.id])
    controller.closeHistoryComparison()
    assert.equal(controller.state.historyComparison, null)
    assert.equal(controller.state.workspaceHistorySelectedId, thirdEntry.id)
    assert.equal(controller.state.workspaceHistoryDetail, originalDetail)
    assert.equal(controller.state.result, originalResult)
    assert.deepEqual(controller.state.responses, originalCards)
    assert.equal(fixture.runs, 1)
    assert.deepEqual(fixture.host.edits, [])
    assert.deepEqual(fixture.writes, [])
  } finally { fixture.dispose() }
})

test('Show all lets users choose an unrelated response without silently defaulting to one', async () => {
  const entries = [unrelatedEntry, newerEntry, thirdEntry, firstEntry]
  const fixture = await comparisonSession({ list: async () => entries, sameEndpoint: async () => [newerEntry.id] })
  const { controller, reads } = fixture
  try {
    await controller.toggleWorkspaceHistory()
    await fixture.open()
    assert.equal(controller.state.historyComparison?.comparisonId, '')
    assert.equal(reads.length, 1)
    await controller.setHistoryComparisonShowAll(true)
    assert.equal(controller.state.historyComparison?.comparisonId, '')
    assert.deepEqual(comparisonCandidates(entries, controller.state.historyComparison!).map(({ id }) => id),
      [unrelatedEntry.id, newerEntry.id, firstEntry.id])
    await controller.chooseHistoryComparisonEntry(unrelatedEntry.id)
    assert.equal(controller.state.historyComparison?.comparisonId, unrelatedEntry.id)
    assert.ok(controller.state.historyComparison?.result)
    await controller.setHistoryComparisonShowAll(false)
    assert.equal(controller.state.historyComparison?.comparisonId, '')
    assert.equal(controller.state.historyComparison?.result, null)
    assert.equal(fixture.runs, 0)
    assert.deepEqual(fixture.writes, [])
  } finally { fixture.dispose() }
})

test('closing a filtered lookup or switching to Show all suppresses late matching results', async () => {
  for (const action of ['close', 'all', 'workspace'] as const) {
    const pending = deferred<string[]>()
    const fixture = await comparisonSession({ sameEndpoint: () => pending.promise })
    const { controller, lookups, reads } = fixture
    try {
      await controller.toggleWorkspaceHistory()
      await controller.selectWorkspaceHistory(thirdEntry.id)
      const finding = controller.openHistoryComparison()
      assert.equal(controller.state.historyComparison?.matching, true)
      if (action === 'close') controller.closeHistoryComparison()
      if (action === 'all') await controller.setHistoryComparisonShowAll(true)
      if (action === 'workspace') { fixture.project.change(secondScope); await controller.settled() }
      assert.equal(lookups[0].signal.aborted, true)
      pending.resolve([secondEntry.id])
      await finding
      assert.equal(reads.length, 1)
      if (action === 'all') {
        assert.equal(controller.state.historyComparison?.showAll, true)
        assert.equal(controller.state.historyComparison?.comparisonId, '')
      } else assert.equal(controller.state.historyComparison, null)
    } finally { fixture.dispose() }
  }
})

test('an unavailable endpoint lookup offers Show all but a missing anchor closes the comparison', async () => {
  let missing = false
  const fixture = await comparisonSession({
    async sameEndpoint() {
      if (missing) return null
      throw new Error('fixture: do not show internal details')
    }
  })
  const { controller, reads } = fixture
  try {
    await controller.toggleWorkspaceHistory()
    await fixture.open()
    assert.equal(reads.length, 1)
    assert.equal(controller.state.historyComparison?.message, 'Could not find runs for this endpoint. Use Show all to choose a response.')
    await controller.setHistoryComparisonShowAll(true)
    await controller.chooseHistoryComparisonEntry(secondEntry.id)
    assert.ok(controller.state.historyComparison?.result)
    missing = true
    await controller.setHistoryComparisonShowAll(false)
    assert.equal(controller.state.historyComparison, null)
    assert.equal(controller.state.workspaceHistoryDetail, null)
    assert.equal(controller.state.workspaceHistoryMessage, 'The selected history entry is no longer available. Choose another response.')
  } finally { fixture.dispose() }
})

test('History requires two entries and clears an earlier diff when the new target cannot be read', async () => {
  let entries = [firstEntry]
  let failId = ''
  let missing = false
  const fixture = await comparisonSession({
    list: async () => entries,
    async get(_scope, id) {
      if (id !== failId) return comparisonDetail(id)
      if (missing) return null
      throw new Error('inaccessible fixture')
    }
  })
  const { controller } = fixture
  try {
    await controller.toggleWorkspaceHistory()
    await fixture.open(firstEntry)
    assert.equal(controller.state.historyComparison, null)
    entries = [thirdEntry, secondEntry, firstEntry]
    await controller.toggleWorkspaceHistory()
    await controller.toggleWorkspaceHistory()
    await fixture.open()
    await controller.setHistoryComparisonShowAll(true)
    for (const absent of [true, false]) {
      failId = ''
      await controller.chooseHistoryComparisonEntry(firstEntry.id)
      assert.ok(controller.state.historyComparison?.result)
      failId = secondEntry.id
      missing = absent
      await controller.chooseHistoryComparisonEntry(secondEntry.id)
      assert.equal(controller.state.historyComparison?.result, null)
      assert.equal(controller.state.historyComparison?.comparisonId, '')
      assert.equal(controller.state.historyComparison?.message, absent
        ? 'That response is no longer available. Choose another response.'
        : 'Could not load the saved responses. Choose a response to try again.')
    }
    assert.equal(fixture.runs, 0)
    assert.deepEqual(fixture.writes, [])
  } finally { fixture.dispose() }
})

test('changing the pair rejects late reads without ending the newer loading state', async () => {
  const oldRead = deferred<HistoryDetail>()
  const newRead = deferred<HistoryDetail>()
  const enteredOld = deferred<void>()
  const enteredNew = deferred<void>()
  const fixture = await comparisonSession({
    async get(_scope, id) {
      if (id === firstEntry.id) { enteredOld.resolve(); return oldRead.promise }
      if (id === secondEntry.id) { enteredNew.resolve(); return newRead.promise }
      return comparisonDetail(id)
    }
  })
  const { controller, reads } = fixture
  try {
    await controller.toggleWorkspaceHistory()
    await fixture.open()
    await controller.setHistoryComparisonShowAll(true)
    const old = controller.chooseHistoryComparisonEntry(firstEntry.id)
    await enteredOld.promise
    const current = controller.chooseHistoryComparisonEntry(secondEntry.id)
    await enteredNew.promise
    assert.equal(reads[2].signal.aborted, true)
    oldRead.reject(new Error('late fixture error'))
    await old
    assert.equal(controller.state.historyComparison?.message, 'Loading saved responses…')
    assert.equal(controller.state.historyComparison?.comparisonId, secondEntry.id)
    assert.equal(controller.state.historyComparison?.result, null)
    newRead.resolve(comparisonDetail(secondEntry.id))
    await current
    assert.deepEqual(reads.map(({ id }) => id), [thirdEntry.id, thirdEntry.id, firstEntry.id, thirdEntry.id, secondEntry.id])
    assert.equal(controller.state.historyComparison?.result?.comparison.body, 'comparison')
  } finally { fixture.dispose() }
})

test('closing, clearing, or losing the verified scope discards even a late second response', async () => {
  for (const action of ['back', 'close', 'clear', 'workspace', 'root', 'dispose'] as const) {
    const enteredSecond = deferred<void>()
    const lateSecond = deferred<HistoryDetail>()
    const fixture = await comparisonSession({
      async get(_scope, id) {
        if (id !== secondEntry.id) return comparisonDetail(id)
        enteredSecond.resolve()
        return lateSecond.promise
      }
    })
    const { controller, project, reads } = fixture
    try {
      await controller.toggleWorkspaceHistory()
      await fixture.open()
      await controller.setHistoryComparisonShowAll(true)
      const comparing = controller.chooseHistoryComparisonEntry(secondEntry.id)
      await enteredSecond.promise
      assert.equal(controller.state.historyComparison?.result, null)
      if (action === 'back') controller.closeHistoryComparison()
      if (action === 'close') await controller.toggleWorkspaceHistory()
      if (action === 'clear') await controller.clearWorkspaceHistory()
      if (action === 'workspace') { project.change(secondScope); await controller.settled() }
      if (action === 'root') {
        project.change({ ...firstScope, rootKey: secondScope.rootKey })
        await controller.reloadEnvironments()
      }
      if (action === 'dispose') controller.dispose()
      assert.equal(reads[2].signal.aborted, true, action)
      lateSecond.resolve(comparisonDetail(secondEntry.id))
      await comparing
      assert.equal(controller.state.historyComparison, null, action)
      assert.deepEqual(fixture.writes, action === 'clear' ? ['clear:first'] : [])
      assert.deepEqual(fixture.host.edits, [])
      assert.equal(fixture.runs, 0)
    } finally { fixture.dispose() }
  }
})

test('a same-scope History refresh after an in-flight run evicts a displayed pair if an entry disappears', async () => {
  let entries = [firstEntry, secondEntry, thirdEntry]
  const started = deferred<void>()
  const pending = deferred<HttpRunOutput>()
  const fixture = await comparisonSession({
    list: async () => entries,
    run: () => { started.resolve(); return pending.promise }
  })
  const { controller, reads } = fixture
  try {
    const running = controller.run()
    await started.promise
    await controller.toggleWorkspaceHistory()
    await fixture.open()
    await controller.setHistoryComparisonShowAll(true)
    await controller.chooseHistoryComparisonEntry(secondEntry.id)
    assert.ok(controller.state.historyComparison?.result)
    entries = [firstEntry, thirdEntry]
    pending.resolve({ result, history: 'saved', historyId: thirdEntry.id })
    await running
    assert.deepEqual(controller.state.workspaceHistoryEntries, entries)
    assert.equal(controller.state.historyComparison?.result, null)
    assert.equal(controller.state.historyComparison?.comparisonId, '')
    assert.equal(controller.state.historyComparison?.message, 'That response is no longer available. Choose another response.')
    assert.equal(reads.length, 3)
    assert.equal(fixture.runs, 1)
    assert.deepEqual(fixture.writes, [])
  } finally { fixture.dispose() }
})

test('a same-scope History refresh restarts a pending endpoint lookup and ignores its late matches', async () => {
  const runStarted = deferred<void>()
  const pendingRun = deferred<HttpRunOutput>()
  const lookupStarted = deferred<void>()
  const oldMatches = deferred<string[]>()
  const refreshed = deferred<void>()
  let lookupCount = 0
  const fixture = await comparisonSession({
    run: () => { runStarted.resolve(); return pendingRun.promise },
    render: (state) => { if (state.historyComparison?.result) refreshed.resolve() },
    sameEndpoint: () => {
      if (++lookupCount > 1) return Promise.resolve([secondEntry.id])
      lookupStarted.resolve()
      return oldMatches.promise
    }
  })
  const { controller, lookups, reads } = fixture
  try {
    const running = controller.run()
    await runStarted.promise
    await controller.toggleWorkspaceHistory()
    const opening = fixture.open()
    await lookupStarted.promise
    assert.equal(controller.state.historyComparison?.matching, true)

    pendingRun.resolve({ result, history: 'saved', historyId: thirdEntry.id })
    await running
    await refreshed.promise
    assert.deepEqual(lookups.map(({ scope, id }) => [scope, id]), [[firstScope, thirdEntry.id], [firstScope, thirdEntry.id]])
    assert.equal(lookups[0].signal.aborted, true)
    assert.equal(controller.state.historyComparison?.comparisonId, secondEntry.id)
    assert.ok(controller.state.historyComparison?.result)

    oldMatches.resolve([firstEntry.id])
    await opening
    assert.equal(controller.state.historyComparison?.comparisonId, secondEntry.id)
    assert.deepEqual(reads.map(({ id }) => id), [thirdEntry.id, thirdEntry.id, secondEntry.id])
    assert.equal(fixture.runs, 1)
    assert.deepEqual(fixture.host.edits, [])
    assert.deepEqual(fixture.writes, [])
  } finally { fixture.dispose() }
})
