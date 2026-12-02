import { assert, mockEditorHost, test } from 'orca/testing'
import { createController } from './controller'
import type { WorkspaceHistory } from './http-history'
import type { ProjectEnvironments } from './project-environments'
import { environmentCollection, type EnvironmentScope } from '../src/http/environments'
import type { HistoryDetail, HistoryEntry } from '../src/http-history'
import type { HandlerOutput } from '../src/http/handler-contract'
import type { GlobalSnapshot } from '../src/http/global-contract'
import type { HttpResult } from '../src/http/transport'
import type { ProjectGlobals } from './project-globals'

const firstScope: EnvironmentScope = { workspaceId: 'first', rootKey: 'a'.repeat(64) }
const secondScope: EnvironmentScope = { workspaceId: 'second', rootKey: 'b'.repeat(64) }
const firstEntry: HistoryEntry = {
  id: '00000000-0000-4000-8000-000000000001', completedAt: 1_800_000_000_000,
  method: 'GET', status: 200, truncated: false
}
const secondEntry: HistoryEntry = { ...firstEntry, id: '00000000-0000-4000-8000-000000000002', status: 404 }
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
