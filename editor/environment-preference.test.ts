import { assert, test } from 'orca/testing'
import type { EditorDocumentApi } from 'orca/frame'
import { createController, type EditorState } from './controller'
import { createPreferenceSession, type EnvironmentPreferences, type PreferenceView } from './environment-preference'
import { createEnvironmentPreferenceStore } from '../src/environment-preference'
import type { EnvironmentPreferenceChange } from '../src/http/environment-preference-contract'
import { environmentCollection, type Environments, type EnvironmentScope } from '../src/http/environments'
import { memoryStorage } from '../tests/response-fixture'
import type { HttpResult } from '../src/http/transport'
import { createResponseStore } from '../src/responses'

const scope = { workspaceId: 'fixture', rootKey: 'a'.repeat(64) }
const answer: HttpResult = { ok: true, status: 200, statusText: 'OK', durationMs: 0, headers: [], body: 'fixture', truncated: false }
const text = '### Request\nGET https://{{host}}'
function document(text: string) {
  const listeners = new Set<Parameters<EditorDocumentApi['onDidChange']>[0]>()
  return {
    onDidChange(listener: Parameters<EditorDocumentApi['onDidChange']>[0]) {
      listeners.add(listener)
      listener({ version: 1, readOnly: false, content: { kind: 'text', text } })
      return { dispose() { listeners.delete(listener) } }
    },
    replace(value: string) { text = value; for (const listener of listeners) listener({ version: 2, readOnly: false, content: { kind: 'text', text } }) }
  }
}
function fixture() {
  const storage = memoryStorage()
  const listeners = new Set<(change: EnvironmentPreferenceChange) => void>()
  const control = { notify: true, failRead: false, failWrite: false }
  const notify = (change: EnvironmentPreferenceChange) => { if (control.notify) for (const listener of listeners) listener(change) }
  let store = createEnvironmentPreferenceStore(storage, notify)
  const api: EnvironmentPreferences = {
    async read(scope, signal) {
      signal.throwIfAborted()
      if (control.failRead) throw new Error('PRIVATE_FRAGMENT')
      return store.read(scope, async () => {})
    },
    async write(scope, selection) {
      if (control.failWrite) throw new Error('PRIVATE_FRAGMENT')
      return store.write(scope, selection, async () => {})
    },
    onDidChange(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener) } } }
  }
  const project = {
    async read(id: string, path: string | null) {
      const values: Environments = path === 'only/requests.http' ? { 'file:only': { host: 'only.test' } }
        : { 'file:dev': { host: 'dev.test' }, 'file:prod': { host: 'prod.test' } }
      const collection = environmentCollection(values, {}, true, false)
      collection.options = collection.names.map((id) => ({ id, name: id.slice(5), group: 'For File', directory: '.' }))
      return { ok: true as const, root: '/fixture', scope: { ...scope, workspaceId: id }, collection }
    },
    onDidChange(listener: (id: string | null) => void) { listener('fixture'); return { dispose() {} } }
  }
  const make = (source = document(text), run = async () => answer) => createController(source, run, () => {},
    undefined, undefined, project, undefined, undefined, api)
  return { storage, api, project, make, control, read: (current = scope) => store.read(current, async () => {}),
    set: (selection: string, current = scope) => store.write(current, selection, async () => {}),
    restart() { store = createEnvironmentPreferenceStore(storage, notify) } }
}

test('two files without directives share a workspace choice across open views, recreation, Reload, Source edits and worker restart', async () => {
  const f = fixture()
  let calls = 0
  const source = document(text)
  const first = f.make(source, async () => { calls++; return answer })
  const second = f.make()
  let recreated: ReturnType<typeof f.make> | undefined
  try {
    await first.settled(); await second.settled()
    first.setEnvironment('file:dev')
    await first.settled(); await second.settled()
    assert.equal(first.state.environment, 'file:dev')
    assert.equal(second.state.environment, 'file:dev')
    second.setEnvironment('file:prod')
    await second.settled(); await first.settled()
    assert.equal(first.state.requests[0].request?.url, 'https://prod.test')
    source.replace(text + '\n# Source edit')
    await first.settled()
    await first.reloadEnvironments()
    assert.equal(first.state.environment, 'file:prod')
    second.dispose()
    f.restart()
    recreated = f.make()
    await recreated.settled()
    assert.equal(recreated.state.environment, 'file:prod')
    assert.equal((await f.read()).selection, 'file:prod')
    assert.deepEqual(Object.values(Object.fromEntries(f.storage.values)), [{ version: 1, selection: 'file:prod' }])
    assert.equal(calls, 0)
  } finally { first.dispose(); second.dispose(); recreated?.dispose() }
})

test('a shared environment unavailable in one file is not substituted, sent or deleted; No environment clears every view', async () => {
  const f = fixture()
  let calls = 0
  const first = f.make()
  const missing = f.make(document('# @http-file only/requests.http\n' + text), async () => { calls++; return answer })
  try {
    await first.settled(); await missing.settled()
    first.setEnvironment('file:dev')
    await first.settled(); await missing.settled()
    assert.equal(missing.state.environment, 'file:dev')
    assert.deepEqual(missing.state.environments, ['file:only'])
    assert.match(missing.state.environmentPreferenceMessage, /unavailable/)
    await missing.run()
    assert.equal(calls, 0)
    assert.equal((await f.read()).selection, 'file:dev')
    missing.setEnvironment('')
    await missing.settled(); await first.settled()
    assert.equal(first.state.environment, '')
    assert.equal((await f.read()).selection, '')
    assert.equal(f.storage.values.size, 0)
  } finally { first.dispose(); missing.dispose() }
})

test('rapid choices and Reload preserve the last intent, and Run waits for a pending save instead of sending early', async () => {
  const f = fixture()
  const original = f.api.write
  let entered!: () => void
  let finish!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { finish = resolve })
  f.api.write = async (scope, selection) => { entered(); await gate; return original(scope, selection) }
  let calls = 0
  const controller = f.make(document(text), async () => { calls++; return answer })
  try {
    await controller.settled()
    controller.setEnvironment('file:dev')
    await started
    controller.setEnvironment('file:prod')
    const reload = controller.reloadEnvironments()
    assert.equal(calls, 0)
    finish()
    await reload; await controller.settled()
    assert.equal(controller.state.environment, 'file:prod')
    assert.equal((await f.read()).selection, 'file:prod')
    await controller.run()
    assert.equal(calls, 1)
  } finally { finish?.(); controller.dispose() }
})

test('Run waits for an in-flight preference save before preparing its request', async () => {
  const f = fixture()
  const original = f.api.write
  let entered!: () => void
  let finish!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { finish = resolve })
  f.api.write = async (scope, selection) => { entered(); await gate; return original(scope, selection) }
  let calls = 0
  const controller = f.make(document(text), async () => { calls++; return answer })
  try {
    await controller.settled()
    controller.setEnvironment('file:dev')
    await started
    const running = controller.run()
    assert.equal(calls, 0)
    finish()
    await running
    assert.equal(calls, 1)
    assert.equal(controller.state.requestPreview?.text, 'GET https://dev.test')
  } finally { finish?.(); controller.dispose() }
})

test('another view changing the environment cancels active transport and ignores its late response', async () => {
  const f = fixture()
  await f.set('file:dev')
  let entered!: () => void
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  const started = new Promise<void>((resolve) => { entered = resolve })
  const first = createController(document(text), (_text, currentSignal) => {
    signal = currentSignal
    entered()
    return new Promise((resolve) => { finish = resolve })
  }, () => {}, undefined, undefined, f.project, undefined, undefined, f.api)
  const second = f.make()
  try {
    await first.settled(); await second.settled()
    const running = first.run()
    await started
    second.setEnvironment('file:prod')
    await second.settled(); await first.settled()
    assert.equal(signal.aborted, true)
    assert.equal(first.state.environment, 'file:prod')
    finish(answer)
    await running
    assert.equal(first.state.result, null)
    assert.equal(first.state.running, false)
  } finally { first.dispose(); second.dispose() }
})

test('shared selection changes preserve literal request captures while marking the earlier response stale', async () => {
  const f = fixture()
  const responseStore = createResponseStore(memoryStorage())
  const history = {
    read: (id: string | null) => responseStore.read('fixture', id),
    save: (id: string | null, input: Parameters<typeof responseStore.save>[2]) => responseStore.save('fixture', id, input),
    clear: (id: string | null) => responseStore.clear('fixture', id),
    matches: responseStore.matches, identify: responseStore.identify,
    get: (id: string | null, key: string) => responseStore.get('fixture', id, key)
  }
  let current!: EditorState
  const first = createController(document(text), async () => answer, (state) => { current = state },
    undefined, history, f.project, undefined, undefined, f.api)
  const second = f.make()
  try {
    await first.settled(); await second.settled()
    first.setEnvironment('file:dev')
    await first.settled(); await second.settled()
    await first.run()
    const captured = first.state.requestPreview
    second.setEnvironment('file:prod')
    await second.settled(); await first.settled()
    assert.equal(current.environment, 'file:prod')
    assert.deepEqual(current.requestPreview, captured)
    assert.equal(current.requestPreview?.environment, 'dev')
    assert.equal(current.responses[0]?.stale, true)
    assert.equal(current.stale, true)
  } finally { first.dispose(); second.dispose() }
})

test('an explicit Run refreshes a missed preference notification and requires review before using a newly discovered choice', async () => {
  const f = fixture()
  await f.set('file:dev')
  let calls = 0
  const controller = f.make(document(text), async () => { calls++; return answer })
  try {
    await controller.settled()
    f.control.notify = false
    await f.set('file:prod')
    await controller.run()
    assert.equal(calls, 0)
    assert.equal(controller.state.environment, 'file:prod')
    assert.match(controller.state.message, /press Run again/)
    await controller.run()
    assert.equal(calls, 1)
    assert.equal(controller.state.requestPreview?.environment, 'prod')
  } finally { controller.dispose() }
})

test('failed preference reads and writes never echo errors or run with an unconfirmed selection', async () => {
  const f = fixture()
  await f.set('file:dev')
  let calls = 0
  f.control.failRead = true
  const controller = f.make(document('GET https://literal.test'), async () => { calls++; return answer })
  try {
    await controller.settled()
    assert.equal(controller.state.environmentPreferenceError, true)
    await controller.run()
    assert.equal(calls, 0)
    assert.equal(JSON.stringify(controller.state).includes('PRIVATE_FRAGMENT'), false)
    f.control.failRead = false
    await controller.reloadEnvironments()
    assert.equal(controller.state.environment, 'file:dev')
    f.control.failWrite = true
    controller.setEnvironment('file:prod')
    await controller.settled()
    assert.equal(controller.state.environmentPreferenceError, true)
    assert.equal((await f.read()).selection, 'file:dev')
    assert.equal(controller.state.environmentPreferenceMessage.includes('PRIVATE_FRAGMENT'), false)
    await controller.run()
    assert.equal(calls, 0)
    f.control.failWrite = false
    controller.setEnvironment('')
    await controller.settled()
    await controller.run()
    assert.equal(calls, 1)
  } finally { controller.dispose() }
})

test('late reads cannot undo a newer choice, and closing a view does not undo an already accepted save', async () => {
  const f = fixture()
  const updates: PreferenceView[] = []
  const session = createPreferenceSession(f.api, (view) => updates.push(view))
  await session.open(scope)
  const originalRead = f.api.read
  let finish!: (value: Awaited<ReturnType<typeof originalRead>>) => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const old = await f.read()
  f.api.read = async () => {
    f.api.read = originalRead
    entered()
    return new Promise((resolve) => { finish = resolve })
  }
  const pending = session.refresh()
  await started
  session.set('file:prod')
  // This write is delivered without waiting for the delayed read.
  const saved = await f.read()
  finish(saved)
  await pending; await session.settled()
  assert.equal(updates.at(-1)?.selection, 'file:prod')
  assert.ok(updates.every((view) => !view.error))
  const originalWrite = f.api.write
  let accepted!: () => void
  let complete!: () => void
  const writeStarted = new Promise<void>((resolve) => { accepted = resolve })
  const writeGate = new Promise<void>((resolve) => { complete = resolve })
  f.api.write = async (current, selection) => {
    const saved = await originalWrite(current, selection)
    accepted()
    await writeGate
    return saved
  }
  session.set('file:dev')
  await writeStarted
  session.dispose()
  complete()
  await session.settled()
  assert.equal((await f.read()).selection, 'file:dev')
  assert.equal(old.selection, '')
})

test('workspace/root changes discard late snapshots and never import another scope preference', async () => {
  const f = fixture()
  await f.set('file:dev')
  const other: EnvironmentScope = { workspaceId: 'other', rootKey: 'b'.repeat(64) }
  await f.set('file:prod', other)
  const updates: PreferenceView[] = []
  const session = createPreferenceSession(f.api, (view) => updates.push(view))
  const original = f.api.read
  let finish!: (value: Awaited<ReturnType<typeof original>>) => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  f.api.read = async (current, signal) => current.workspaceId === 'fixture'
    ? (entered(), new Promise((resolve) => { finish = resolve })) : original(current, signal)
  try {
    const obsolete = session.open(scope)
    await started
    await session.open(other)
    finish(await f.read())
    await obsolete
    assert.equal(updates.at(-1)?.selection, 'file:prod')
    assert.equal((await f.read()).selection, 'file:dev')
  } finally { session.dispose() }
})
