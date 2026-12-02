import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createEnvironmentPreferenceStore, environmentPreferenceKey } from './environment-preference'
import { validEnvironmentSelection } from './http/environment-preference-contract'
import { memoryStorage } from '../tests/response-fixture'
import { withProjectFixture } from '../tests/project-fixture'
import { createWorker } from './worker'
import type { JsonValue, PluginBridgeApi } from 'orca/host'
import type { EditorDocumentApi, OrcaFrameApi } from 'orca/frame'
import { createController } from '../editor/controller'
import { createProjectEnvironments } from '../editor/project-environments'
import { createEnvironmentPreferences } from '../editor/environment-preference'
import type { EnvironmentPreferenceChange } from './http/environment-preference-contract'

const scope = { workspaceId: 'fixture', rootKey: 'a'.repeat(64) }
const authorize = async () => {}

test('workspace preferences persist only an option identifier, survive store recreation, isolate roots and clear their own key', async () => {
  const storage = memoryStorage()
  storage.values.set('legacy-response', { untouched: true })
  const changes: unknown[] = []
  let store = createEnvironmentPreferenceStore(storage, (change) => changes.push(change))
  assert.equal((await store.read(scope, authorize)).selection, '')
  const saved = await store.write(scope, 'file:development', authorize)
  assert.deepEqual(storage.values.get(environmentPreferenceKey(scope)), { version: 1, selection: 'file:development' })
  assert.equal(JSON.stringify(changes).includes('development'), false)
  assert.equal((await store.read({ ...scope, workspaceId: 'another' }, authorize)).selection, '')
  assert.equal((await store.read({ ...scope, rootKey: 'b'.repeat(64) }, authorize)).selection, '')
  store = createEnvironmentPreferenceStore(storage)
  const restored = await store.read(scope, authorize)
  assert.equal(restored.selection, 'file:development')
  assert.notEqual(restored.epoch, saved.epoch)
  await store.write(scope, '', authorize)
  assert.equal(storage.values.has(environmentPreferenceKey(scope)), false)
  assert.deepEqual(storage.values.get('legacy-response'), { untouched: true })
})

test('invalid selections and corrupt records never become preferences or expose their contents', async () => {
  const storage = memoryStorage()
  const store = createEnvironmentPreferenceStore(storage)
  for (const selection of [null, {}, [], 'project:somewhere:dev', 'file:', 'file:%ZZ', 'file:%0A', 'file:\ud800', 'file:' + 'x'.repeat(129)]) {
    assert.equal(validEnvironmentSelection(selection), false)
    await assert.rejects(store.write(scope, selection as never, authorize))
  }
  assert.equal(validEnvironmentSelection(`file:${encodeURIComponent('Desarrollo local')}`), true)
  assert.deepEqual([...storage.values], [])
  const invalidRecords: JsonValue[] = [[], 'PRIVATE_FRAGMENT', { version: 2, selection: 'file:dev' }, {
    version: 1, selection: 'file:dev', token: 'PRIVATE_FRAGMENT'
  }]
  for (const value of invalidRecords) {
    storage.values.set(environmentPreferenceKey(scope), value)
    await assert.rejects(store.read(scope, authorize), (error: Error) => !error.message.includes('PRIVATE_FRAGMENT'))
  }
  await assert.rejects(store.write({ ...scope, rootKey: '../invalid' }, 'file:dev', authorize))
})

test('queued writes keep their order, reads wait for them, and authorization is checked after waiting', async () => {
  const storage = memoryStorage()
  let finish!: () => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const store = createEnvironmentPreferenceStore({
    ...storage, async set(key, value) { entered(); await gate; await storage.set(key, value) }
  })
  let active = true
  const first = store.write(scope, 'file:dev', authorize)
  await started
  const stale = store.write(scope, 'file:production', async () => {
    if (!active) throw new Error('The workspace changed.')
  })
  const staleResult = assert.rejects(stale, /workspace changed/)
  const read = store.read(scope, authorize)
  active = false
  finish()
  await first
  await staleResult
  assert.equal((await read).selection, 'file:dev')
  await store.write(scope, 'file:production', authorize)
  assert.equal((await store.read(scope, authorize)).selection, 'file:production')
})

test('read, write and delete failures preserve saved preferences, do not notify success and leave the queue usable', async () => {
  const storage = memoryStorage()
  let fail = ''
  let changes = 0
  const store = createEnvironmentPreferenceStore({
    async get(key) { if (fail === 'get') throw new Error('PRIVATE_FRAGMENT'); return storage.get(key) },
    async set(key, value) { if (fail === 'set') throw new Error('PRIVATE_FRAGMENT'); await storage.set(key, value) },
    async delete(key) { if (fail === 'delete') throw new Error('PRIVATE_FRAGMENT'); await storage.delete(key) }
  }, () => { changes++ })
  await store.write(scope, 'file:dev', authorize)
  for (fail of ['get', 'set', 'delete']) {
    await assert.rejects(fail === 'get' ? store.read(scope, authorize) : store.write(scope, fail === 'set' ? 'file:prod' : '', authorize),
      (error: Error) => !error.message.includes('PRIVATE_FRAGMENT'))
    assert.deepEqual(storage.values.get(environmentPreferenceKey(scope)), { version: 1, selection: 'file:dev' })
    assert.equal(changes, 1)
  }
  fail = ''
  assert.equal((await store.read(scope, authorize)).selection, 'file:dev')
  await store.write(scope, '', authorize)
  assert.equal(changes, 2)
})

test('a scope change during a storage read discards its result; an accepted write still completes in its original scope', async () => {
  const storage = memoryStorage()
  const store = createEnvironmentPreferenceStore(storage)
  let active = true
  const check = async () => { if (!active) throw new Error('Workspace changed.') }
  const lateRead = createEnvironmentPreferenceStore({
    ...storage, async get(key) { active = false; return storage.get(key) }
  })
  await store.write(scope, 'file:dev', authorize)
  await assert.rejects(lateRead.read(scope, check), /Workspace changed/)
  active = true
  const lateWrite = createEnvironmentPreferenceStore({
    ...storage, async set(key, value) { active = false; await storage.set(key, value) }
  })
  await lateWrite.write(scope, 'file:prod', check)
  assert.equal((await store.read(scope, authorize)).selection, 'file:prod')
})

test('real worker bridge restores after restart, validates scope and storage approval, and never saves configurations or runs HTTP', async () => {
  await withProjectFixture(async (root, write) => {
    await write('http-client.private.env.json', { dev: { token: 'FICTIONAL_NEVER_PERSIST' } })
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', { workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }], truncated: false })
    let calls = 0
    const make = () => mountWorker(createWorker(async () => { calls++; throw new Error('Must not send HTTP.') }), { host })
    let worker = await make()
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      const current = project.scope
      await worker.request('http.environment.preference.write', { scope: current, selection: 'file:dev' })
      assert.equal((await worker.request('http.environment.preference.read', { scope: current })).selection, 'file:dev')
      assert.deepEqual(Object.values(host.data().storage), [{ version: 1, selection: 'file:dev' }])
      assert.equal(JSON.stringify(worker.posts).includes('selection'), false)
      assert.equal(JSON.stringify(host.data().storage).includes('FICTIONAL_NEVER_PERSIST'), false)
      await assert.rejects(worker.request('http.environment.preference.read', { scope: { ...current, rootKey: 'b'.repeat(64) } }))
      await assert.rejects(worker.request('http.environment.preference.write', { scope: { ...current, workspaceId: 'other' }, selection: '' }))
      await worker.deactivate()
      worker = await make()
      assert.equal((await worker.request('http.environment.preference.read', { scope: current })).selection, 'file:dev')
      host.respond('workspace.readContext', null)
      await assert.rejects(worker.request('http.environment.preference.write', { scope: current, selection: 'file:prod' }))
      assert.equal(calls, 0)
      assert.deepEqual(worker.logs, [])
    } finally { await worker.deactivate() }
  })
})

test('real editor adapters share and restore a root environment without document directives, HTTP or edits', async () => {
  await withProjectFixture(async (root, write) => {
    await write('http-client.env.json', { dev: { host: 'dev.fixture.test' }, prod: { host: 'prod.fixture.test' } })
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', { workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }], truncated: false })
    let calls = 0
    const worker = await mountWorker(createWorker(async () => { calls++; throw new Error('Must not send HTTP.') }), { host })
    const listeners = new Set<(change: EnvironmentPreferenceChange) => void>()
    let delivered = 0
    const bridge = {
      async request(name: string, input: unknown) {
        const output = await worker.request(name as never, input as never)
        while (delivered < worker.posts.length) {
          const post = worker.posts[delivered++]
          if (post.event === 'http.environment.preference.changed') {
            for (const listener of listeners) listener(post.payload as EnvironmentPreferenceChange)
          }
        }
        return output
      },
      on(_event: string, listener: (change: EnvironmentPreferenceChange) => void) {
        listeners.add(listener)
        return { dispose() { listeners.delete(listener) } }
      }
    } as unknown as PluginBridgeApi
    const make = () => {
      const document: Pick<EditorDocumentApi, 'onDidChange'> = {
        onDidChange(listener) {
          listener({ version: 1, readOnly: false, content: { kind: 'text', text: 'GET https://{{host}}' } })
          return { dispose() {} }
        }
      }
      const project = createProjectEnvironments({
        host: { call: async () => ({ workspaceId: 'fixture' }) }, plugin: bridge,
        on: () => ({ dispose() {} })
      } as unknown as Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>)
      return createController(document, async () => { calls++; throw new Error('Must not send HTTP.') }, () => {},
        undefined, undefined, project, undefined, undefined, createEnvironmentPreferences(bridge))
    }
    const first = make()
    let second = make()
    try {
      await first.settled(); await second.settled()
      first.setEnvironment('file:dev')
      await first.settled(); await second.settled()
      assert.equal(second.state.environment, 'file:dev')
      assert.equal(second.state.requests[0].request?.url, 'https://dev.fixture.test')
      second.dispose()
      second = make()
      await second.settled()
      assert.equal(second.state.environment, 'file:dev')
      second.setEnvironment('file:prod')
      await second.settled(); await first.settled()
      assert.equal(first.state.environment, 'file:prod')
      assert.equal(first.state.requests[0].request?.url, 'https://prod.fixture.test')
      assert.equal(calls, 0)
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(Object.values(host.data().storage), [{ version: 1, selection: 'file:prod' }])
    } finally { first.dispose(); second.dispose(); await worker.deactivate() }
  })
})

test('preference access without storage approval is rejected without leaking storage errors or persisting values', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', { workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }], truncated: false })
    const worker = await mountWorker(createWorker(), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      await assert.rejects(worker.request('http.environment.preference.read', { scope: project.scope }))
      await assert.rejects(worker.request('http.environment.preference.write', { scope: project.scope, selection: 'file:dev' }))
      assert.deepEqual(host.data().storage, {})
    } finally { await worker.deactivate() }
  })
})
