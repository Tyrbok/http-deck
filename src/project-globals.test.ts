import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createProjectGlobals, MAX_GLOBAL_PROJECTS } from './project-globals'
import type { GlobalChange } from './http/global-contract'
import { withProjectFixture } from '../tests/project-fixture'
import { createWorker } from './worker'

const scope = { workspaceId: 'fixture', rootKey: 'a'.repeat(64) }

test('project globals merge only new assignments atomically, isolate roots/workspaces and expose no values in notifications', () => {
  const changes: GlobalChange[] = []
  const store = createProjectGlobals((change) => changes.push(change))
  const first = store.write(scope, { releasesUrl: 'https://fixture.test/releases' })
  store.write(scope, { playlistsUrl: 'https://fixture.test/playlists' })
  assert.deepEqual(store.read(scope).variables, {
    releasesUrl: 'https://fixture.test/releases', playlistsUrl: 'https://fixture.test/playlists'
  })
  first.variables.releasesUrl = 'must not mutate the store'
  assert.equal(store.read(scope).variables.releasesUrl, 'https://fixture.test/releases')
  assert.deepEqual(store.read({ ...scope, workspaceId: 'other' }).variables, {})
  assert.deepEqual(store.read({ ...scope, rootKey: 'b'.repeat(64) }).variables, {})
  const before = store.read(scope)
  for (const invalid of [null, [], { good: 'not committed', bad: null }, { secret: '{{privateToken}}' }, { constructor: 'bad' }]) {
    assert.throws(() => store.write(scope, invalid as never))
    assert.deepEqual(store.read(scope), before)
  }
  assert.equal(JSON.stringify(changes).includes('releasesUrl'), false)
  assert.equal(JSON.stringify(changes).includes('https://'), false)
  assert.equal(changes.length, 2)
  const unchanged = store.write(scope, { releasesUrl: 'https://fixture.test/releases' })
  assert.equal(unchanged.revision, before.revision)
  assert.equal(changes.length, 2)
})

test('per-project quotas apply to the merged set without losing earlier assignments or emitting false notifications', () => {
  let events = 0
  const store = createProjectGlobals(() => { events++ })
  const values = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [`v${index}`, 'value']))
  store.write(scope, values)
  assert.throws(() => store.write(scope, { overflow: 'not accepted' }))
  assert.deepEqual(store.read(scope).variables, values)
  assert.equal(events, 1)
  assert.throws(() => store.write(scope, { v0: 'x'.repeat(16 * 1024 + 1) }))
  const fresh = createProjectGlobals()
  fresh.write(scope, { first: 'x'.repeat(16 * 1024) })
  assert.throws(() => fresh.write(scope, {
    second: 'x'.repeat(16 * 1024), third: 'x'.repeat(16 * 1024)
  }))
  assert.deepEqual(Object.keys(fresh.read(scope).variables), ['first'])
})

test('session eviction invalidates cached sets, reads do not extend update order, and worker epochs never restore globals', () => {
  const changes: GlobalChange[] = []
  const store = createProjectGlobals((change) => changes.push(change))
  for (let index = 0; index < MAX_GLOBAL_PROJECTS; index++) {
    store.write({ ...scope, workspaceId: `fixture-${index}` }, { url: `https://fixture-${index}.test` })
  }
  const first = { ...scope, workspaceId: 'fixture-0' }
  const saved = store.read(first)
  store.write(scope, { url: 'https://new.test' })
  assert.deepEqual(store.read(first).variables, {})
  assert.ok(store.read(first).revision > saved.revision)
  assert.ok(changes.some((change) => change.scope.workspaceId === first.workspaceId && change.revision > saved.revision))
  const next = createProjectGlobals()
  assert.notEqual(next.read(scope).epoch, store.read(scope).epoch)
  assert.deepEqual(next.read(scope).variables, {})
  store.clear()
  assert.deepEqual(store.read(scope).variables, {})
})

test('the real globals bridge validates active roots, never writes storage/files or sends HTTP, and resets on worker recreation', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', { workspaces: [{
      id: 'fixture', kind: 'folder', name: 'Fixture', path: root, branch: null, hostId: 'local'
    }], truncated: false, statusTruncated: false })
    let calls = 0
    const make = () => mountWorker(createWorker(async () => { calls++; throw new Error('No HTTP during variable access.') }), { host })
    let worker = await make()
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture', filePath: null })
      assert.ok(project.ok)
      const current = project.scope
      const initial = await worker.request('http.globals.read', { scope: current })
      await worker.request('http.globals.write', { scope: current, variables: { releasesUrl: 'https://fixture.test/releases' } })
      assert.equal((await worker.request('http.globals.read', { scope: current })).variables.releasesUrl, 'https://fixture.test/releases')
      await assert.rejects(worker.request('http.globals.write', { scope: { ...current, workspaceId: 'wrong' }, variables: { url: 'must not commit' } }))
      await assert.rejects(worker.request('http.globals.read', { scope: { ...current, rootKey: 'b'.repeat(64) } }))
      await assert.rejects(worker.request('http.globals.read', null as never))
      host.respond('workspace.readContext', { workspaceId: 'other', branch: 'test', displayName: 'Other', terminals: [] })
      await assert.rejects(worker.request('http.globals.write', { scope: current, variables: { url: 'wrong project' } }))
      await assert.rejects(worker.request('http.globals.read', { scope: current }))
      host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
      assert.equal((await worker.request('http.globals.read', { scope: current })).variables.url, undefined)
      assert.deepEqual(host.data().storage, {})
      assert.equal(host.callsOf('storage.set').length, 0)
      assert.equal(calls, 0)
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
      assert.equal(JSON.stringify(worker.posts).includes('releasesUrl'), false)
      assert.equal(JSON.stringify(worker.posts).includes('https://fixture.test'), false)
      await worker.deactivate()
      worker = await make()
      const empty = await worker.request('http.globals.read', { scope: current })
      assert.deepEqual(empty.variables, {})
      assert.notEqual(empty.epoch, initial.epoch)
    } finally { await worker.deactivate() }
  })
})
