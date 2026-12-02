import { assert, mockEditorHost, test } from 'orca/testing'
import type { OrcaFrameApi } from 'orca/frame'
import { createController } from './controller'
import { createProjectEnvironments, environmentHint, type ProjectEnvironments } from './project-environments'
import { environmentCollection, type ProjectEnvironmentResult } from '../src/http/environments'
import type { HttpResult } from '../src/http/transport'

const text = '### Request\nGET https://{{domain}}\nX-Token: {{token}}'
const answer: HttpResult = { ok: true, status: 200, statusText: 'OK', durationMs: 0, headers: [], body: 'accepted', truncated: false }
function snapshot(id = 'first'): ProjectEnvironmentResult {
  const collection = environmentCollection({ demo: { domain: `${id}.test` } }, { demo: { token: `FAKE_${id}` } }, true, true)
  collection.options = [{ id: 'demo', name: 'demo', group: 'For File', directory: 'service' }]
  return { ok: true, collection, root: `/fixture/${id}`, scope: { workspaceId: id, rootKey: 'a'.repeat(64) } }
}
function provider(read: ProjectEnvironments['read'] = async (id) => snapshot(id)) {
  let listener: ((id: string | null) => void) | undefined
  return {
    read,
    onDidChange(callback: (id: string | null) => void) {
      listener = callback
      callback('first')
      return { dispose() { listener = undefined } }
    },
    change(id: string | null) { listener?.(id) }
  }
}

test('environment diagnostics show only the searched root and fixed status/preferences, with no document or values', () => {
  assert.equal(environmentHint('/fixture/project', '1 environments discovered', ''),
    'Environment root: /fixture/project\n1 environments discovered')
  assert.equal(environmentHint('/fixture/project', 'Invalid environment JSON. File contents have not been displayed.', ''),
    'Environment root: /fixture/project\nInvalid environment JSON. File contents have not been displayed.')
  assert.equal(environmentHint('', 'No active project.', 'Could not restore the environment choice.'),
    'No active project.\nCould not restore the environment choice.')
  assert.equal(environmentHint('', '', ''), '')
})

test('failed discovery retains the searched root for diagnostics and clears configurations without HTTP or edits', async () => {
  const host = mockEditorHost({ text: 'GET https://{{domain}}' })
  const project = provider(async () => ({
    ok: false, root: '/fixture/project', message: 'Invalid environment JSON. File contents have not been displayed.'
  }))
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, undefined, project)
  try {
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.environmentRoot, '/fixture/project')
    assert.ok(controller.state.environmentStatus.includes('Invalid environment JSON'))
    assert.deepEqual(controller.state.environments, [])
    assert.equal(calls, 0)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('opening without a directive discovers root configurations without HTTP, uploads or edits', async () => {
  const host = mockEditorHost({ text })
  const reads: string[][] = []
  const project = provider(async (id, path) => { reads.push([id, path!]); return snapshot(id) })
  const calls: unknown[] = []
  const controller = createController(host.orca.document!, async (source, _signal, scope) => { calls.push({ source, scope }); return answer }, () => {}, undefined, undefined, project)
  try {
    await host.orca.document!.get()
    await controller.settled()
    assert.deepEqual(reads, [['first', null]])
    assert.deepEqual(controller.state.environments, ['demo'])
    assert.equal(controller.state.environmentRoot, '/fixture/first')
    assert.equal(controller.state.environmentOptions[0].group, 'For File')
    assert.equal(controller.state.environment, '')
    controller.setEnvironment('demo')
    assert.deepEqual(calls, [])
    await controller.run()
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], { source: 'GET https://first.test\nX-Token: FAKE_first', scope: { workspaceId: 'first', rootKey: 'a'.repeat(64) } })
    assert.equal(host.text, text)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('a late read for an earlier directive cannot replace the current location, diagnostics or credentials', async () => {
  const host = mockEditorHost({ text: '# @http-file old/requests.http\n' + text })
  let finish!: (result: ProjectEnvironmentResult) => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  let oldSignal!: AbortSignal
  const paths: (string | null)[] = []
  const project = provider((_id, path, signal) => {
    paths.push(path)
    if (path === 'old/requests.http') {
      oldSignal = signal
      entered()
      return new Promise((resolve) => { finish = resolve })
    }
    const result = snapshot()
    if (result.ok) result.collection.discovery = {
      filePath: path, directories: ['new', '.'],
      files: [{ path: 'new/http-client.env.json', kind: 'public', loaded: true }]
    }
    return Promise.resolve(result)
  })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, undefined, project)
  try {
    await host.orca.document!.get()
    await started
    const obsolete = controller.settled()
    host.replace('# @http-file new/requests.http\n' + text)
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(oldSignal.aborted, true)
    controller.setEnvironment('demo')
    finish(snapshot('old'))
    await obsolete
    assert.deepEqual(paths, ['old/requests.http', 'new/requests.http'])
    assert.equal(controller.state.environmentRoot, '/fixture/first')
    assert.equal(controller.state.environmentDiscovery?.filePath, 'new/requests.http')
    assert.equal(controller.state.requests[0].request?.url, 'https://first.test')
    assert.equal(calls, 0)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('workspace changes cancel old work, clear the selection and replace credentials instead of merging projects', async () => {
  const host = mockEditorHost({ text })
  const project = provider()
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  let calls = 0
  const controller = createController(host.orca.document!, (_source, currentSignal) => {
    calls++
    signal = currentSignal
    return new Promise((resolve) => { finish = resolve })
  }, () => {}, undefined, undefined, project)
  try {
    await host.orca.document!.get()
    await controller.settled()
    controller.setEnvironment('demo')
    const pending = controller.run()
    project.change('second')
    assert.equal(signal.aborted, true)
    await controller.settled()
    assert.equal(controller.state.environment, '')
    assert.equal(controller.state.environmentRoot, '/fixture/second')
    controller.setEnvironment('demo')
    assert.equal(controller.state.requests[0].request?.url, 'https://second.test')
    assert.deepEqual(controller.state.requests[0].request?.headers, [['X-Token', 'FAKE_second']])
    finish(answer)
    await pending
    assert.equal(controller.state.result, null)
    assert.equal(calls, 1)
    project.change(null)
    await controller.settled()
    assert.deepEqual(controller.state.environments, [])
    assert.equal(controller.state.environmentRoot, '')
    assert.equal(controller.state.requests[0].request, undefined)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Reload preserves valid selection and failed discovery discards stale credentials without requests', async () => {
  const host = mockEditorHost({ text })
  let fail = false
  let reads = 0
  const project = provider(async () => {
    reads++
    if (fail) throw new Error('SENSITIVE filesystem path')
    return snapshot()
  })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, undefined, project)
  try {
    await host.orca.document!.get()
    await controller.settled()
    controller.setEnvironment('demo')
    await controller.reloadEnvironments()
    assert.equal(controller.state.environment, 'demo')
    assert.equal(reads, 2)
    fail = true
    await controller.reloadEnvironments()
    await controller.settled()
    assert.equal(controller.state.environment, '')
    assert.equal(controller.state.environmentRoot, '')
    assert.deepEqual(controller.state.environments, [])
    assert.equal(controller.state.environmentStatus.includes('SENSITIVE'), false)
    await controller.run()
    assert.equal(calls, 0)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Source edits keep root discovery and the local environment selection without inferring a file path', async () => {
  const host = mockEditorHost({ text: 'GET https://{{domain}}' })
  const reads: (string | null)[] = []
  let calls = 0
  const project = provider(async (_id, path) => { reads.push(path); return snapshot() })
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, undefined, project)
  try {
    await host.orca.document!.get()
    await controller.settled()
    assert.deepEqual(reads, [null])
    assert.deepEqual(controller.state.environments, ['demo'])
    controller.setEnvironment('demo')
    assert.equal(controller.state.requests[0].request?.url, 'https://first.test')
    host.replace(text)
    await host.orca.document!.get()
    await controller.settled()
    assert.deepEqual(reads, [null])
    assert.equal(controller.state.environment, 'demo')
    controller.setEnvironment('demo')
    host.replace('# An ordinary comment\n' + text)
    await host.orca.document!.get()
    await controller.settled()
    assert.deepEqual(reads, [null])
    assert.equal(controller.state.environment, 'demo')
    assert.ok(controller.state.requests[0].request)
    host.replace('GET https://{{domain}}')
    await host.orca.document!.get()
    await controller.settled()
    assert.deepEqual(reads, [null])
    assert.deepEqual(controller.state.environments, ['demo'])
    assert.equal(controller.state.environment, 'demo')
    assert.equal(calls, 0)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('late discovery cannot overwrite a newer workspace scope or render after closing', async () => {
  for (const change of ['workspace', 'close']) {
    const host = mockEditorHost({ text })
    let finish!: (value: ProjectEnvironmentResult) => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    let signal!: AbortSignal
    const project = provider((id, _path, currentSignal) => {
      if (id === 'new') {
        const result = snapshot('new')
        return Promise.resolve(result)
      }
      signal = currentSignal
      entered()
      return new Promise((resolve) => { finish = resolve })
    })
    let renders = 0
    const controller = createController(host.orca.document!, async () => answer, () => { renders++ }, undefined, undefined, project)
    try {
      await host.orca.document!.get()
      await started
      const pending = controller.settled()
      if (change !== 'close') {
        project.change('new')
        await controller.settled()
        assert.equal(controller.state.environmentRoot, '/fixture/new')
      } else controller.dispose()
      assert.equal(signal.aborted, true)
      const before = renders
      finish(snapshot('old'))
      await pending
      assert.equal(renders, before)
      assert.notEqual(controller.state.environmentRoot, '/fixture/old')
    } finally {
      controller.dispose()
      host.dispose()
    }
  }
})

test('the frame adapter ignores late initial context after an event and disposes subscriptions', async () => {
  let finish!: (context: unknown) => void
  let event!: (value: unknown) => void
  let unsubscribed = false
  const orca = {
    on: (_name: string, listener: typeof event) => { event = listener; return { dispose() { unsubscribed = true } } },
    host: { call: () => new Promise((resolve) => { finish = resolve }) },
    plugin: { request: async () => snapshot() }
  } as unknown as Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>
  const adapter = createProjectEnvironments(orca)
  const ids: (string | null)[] = []
  const subscription = adapter.onDidChange((id) => ids.push(id))
  event({ context: { workspaceId: 'new' } })
  finish({ workspaceId: 'old' })
  // Await the already queued continuation, without sleeps or timer-based synchronization.
  await adapter.read('new', 'requests.http', new AbortController().signal)
  assert.deepEqual(ids, ['new'])
  subscription.dispose()
  event({ context: { workspaceId: 'later' } })
  assert.equal(unsubscribed, true)
  assert.deepEqual(ids, ['new'])
})

test('an immediately replayed workspace event cannot be replaced by a stale initial context', async () => {
  const orca = {
    on: (_name: string, listener: (value: unknown) => void) => {
      listener({ context: { workspaceId: 'current' } })
      return { dispose() {} }
    },
    host: { call: async () => ({ workspaceId: 'stale' }) },
    plugin: { request: async () => snapshot() }
  } as unknown as Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>
  const adapter = createProjectEnvironments(orca)
  const ids: (string | null)[] = []
  const subscription = adapter.onDidChange((id) => ids.push(id))
  await adapter.read('current', 'requests.http', new AbortController().signal)
  assert.deepEqual(ids, ['current'])
  subscription.dispose()
})
