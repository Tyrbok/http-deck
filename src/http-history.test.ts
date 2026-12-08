import { assert, test } from 'orca/testing'
import { memoryStorage } from '../tests/response-fixture'
import {
  createHttpHistoryStore, HTTP_HISTORY_MAX_PER_WORKSPACE, HTTP_HISTORY_RETENTION_MS,
  HTTP_HISTORY_MAX_WORKSPACES, HTTP_HISTORY_MAX_ENTRY_BYTES, HistoryStoreError
} from './http-history'
import type { EnvironmentScope } from './http/environments'
import type { HandlerOutput } from './http/handler-contract'
import { requestCaptureText, validRequestVariableMap } from './http/request-variables'

const scope: EnvironmentScope = { workspaceId: 'fixture', rootKey: 'a'.repeat(64) }
const otherScope: EnvironmentScope = { workspaceId: 'other-fixture', rootKey: 'a'.repeat(64) }
const authorize = async () => {}
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const request = {
  method: 'POST',
  url: 'https://example.test/users?token=FICTIONAL_REQUEST_SECRET',
  headers: [['Authorization', 'Bearer FICTIONAL_HEADER_SECRET'], ['Content-Type', 'application/json']] as [string, string][],
  body: '{"name":"Ada"}',
  environment: 'development'
}
const response = {
  ok: true as const, status: 503, statusText: 'Unavailable', durationMs: 7,
  headers: [['set-cookie', 'session=FICTIONAL_RESPONSE_SECRET']] as [string, string][],
  body: '{"error":"FICTIONAL_BODY_SECRET"}', truncated: false
}
const handlerOutput: HandlerOutput = {
  tests: [{ name: 'response validation', status: 'failed', message: 'FICTIONAL_TEST_SECRET' }],
  logs: ['FICTIONAL_HANDLER_SECRET'], truncated: true, stopped: false
}
const capture = (completedAt: number, body = response.body) => ({
  completedAt, request, response: { ...response, body }
})

test('history stores distinct executions per verified workspace and returns detail only on selection', async () => {
  const storage = memoryStorage()
  const store = createHttpHistoryStore(storage, () => 1_800_000_000_000)
  const completedAt = 1_800_000_000_000
  for (const number of [1, 2, 3]) assert.equal(await store.add(scope, id(number), capture(completedAt), authorize), true)

  const entries = await store.list(scope, authorize)
  assert.equal(entries.length, 3)
  assert.deepEqual(entries.map((entry) => entry.id), [id(1), id(2), id(3)])
  assert.equal(entries.every((entry) => entry.method === 'POST' && entry.status === 503), true)
  assert.deepEqual(await store.list(otherScope, authorize), [])

  const detail = await store.get(scope, id(2), authorize)
  assert.deepEqual(detail, {
    id: id(2), completedAt, request, response
  })
  assert.equal(await store.get(otherScope, id(2), authorize), null)

  const index = storage.values.get('http-history.v1.index')
  assert.equal(JSON.stringify(index).includes('FICTIONAL_'), false)
  assert.equal(JSON.stringify(index).includes('https://'), false)
  assert.equal([...storage.values.keys()].some((key) => key.startsWith('responses.v1.')), false)
})

test('same-endpoint lookup returns only opaque IDs for the exact method and URL in the verified root', async () => {
  const storage = memoryStorage()
  let now = 1_800_000_000_000
  const store = createHttpHistoryStore(storage, () => now)
  const otherRoot = { ...scope, rootKey: 'b'.repeat(64) }
  await store.add(scope, id(1), capture(now), authorize)
  await store.add(scope, id(2), {
    ...capture(now), request: { ...request, body: '{"name":"Grace"}', environment: 'preview' }
  }, authorize)
  await store.add(scope, id(3), { ...capture(now), request: { ...request, method: 'PUT' } }, authorize)
  await store.add(scope, id(4), { ...capture(now), request: { ...request, url: `${request.url}&page=2` } }, authorize)
  await store.add(scope, id(5), { ...capture(now), request: { ...request, url: request.url.replace('users', 'teams') } }, authorize)
  await store.add(otherScope, id(6), capture(now), authorize)
  await store.add(otherRoot, id(7), capture(now), authorize)
  await store.add(scope, id(8), capture(now - HTTP_HISTORY_RETENTION_MS + 1), authorize)
  now += 1
  const snapshot = JSON.stringify([...storage.values])
  const signal = new AbortController().signal
  assert.deepEqual(await store.sameEndpoint(scope, id(1), authorize, signal), [id(2)])
  assert.deepEqual(await store.sameEndpoint(scope, id(3), authorize, signal), [])
  assert.equal(await store.sameEndpoint(scope, id(8), authorize, signal), null)
  assert.equal(await store.sameEndpoint(otherScope, id(1), authorize, signal), null)
  assert.equal(await store.sameEndpoint(otherRoot, id(1), authorize, signal), null)
  assert.equal(JSON.stringify([...storage.values]), snapshot)
})

test('cancelled or no longer verified endpoint lookups cannot return stale IDs', async () => {
  const storage = memoryStorage()
  const now = 1_800_000_000_000
  const abort = new AbortController()
  const reads: string[] = []
  let intercept = false
  const store = createHttpHistoryStore({
    ...storage,
    async get(key) {
      if (intercept) {
        reads.push(key)
        if (key.endsWith(id(2))) abort.abort()
      }
      return storage.get(key)
    }
  }, () => now)
  for (const n of [1, 2, 3]) await store.add(scope, id(n), capture(now), authorize)
  intercept = true
  await assert.rejects(store.sameEndpoint(scope, id(1), authorize, abort.signal))
  assert.equal(reads.some((key) => key.endsWith(id(3))), false)
  let checks = 0
  await assert.rejects(store.sameEndpoint(scope, id(1), async () => {
    if (++checks === 3) throw new Error('fictional scope changed')
  }, new AbortController().signal), (error: Error) => error instanceof HistoryStoreError && error.code === 'scope_changed')
})

test('history remains readable after store recreation and keeps full captures unchanged', async () => {
  const storage = memoryStorage()
  const now = 1_800_000_000_000
  const store = createHttpHistoryStore(storage, () => now)
  await store.add(scope, id(4), capture(now), authorize)
  assert.equal(await store.saveHandlerOutput(scope, id(4), handlerOutput, authorize), true)
  const recreated = createHttpHistoryStore(storage, () => now)
  const detail = await recreated.get(scope, id(4), authorize)
  assert.deepEqual(detail?.request, request)
  assert.deepEqual(detail?.response, response)
  assert.deepEqual(detail?.handlerOutput, handlerOutput)
  assert.equal(JSON.stringify(storage.values.get('http-history.v1.index')).includes('FICTIONAL_'), false)
  assert.equal(await recreated.saveHandlerOutput(scope, id(12), handlerOutput, authorize), false)
  await assert.rejects(recreated.saveHandlerOutput(scope, id(4), {
    ...handlerOutput, unvalidated: 'FICTIONAL_EXTRA_SECRET'
  } as never, authorize), (error: Error) => error instanceof HistoryStoreError && error.code === 'unavailable')
})

test('History stores valid occurrence maps, treats invalid legacy maps as unavailable, and counts their bytes', async () => {
  const storage = memoryStorage()
  const now = 1_800_000_000_000
  const store = createHttpHistoryStore(storage, () => now)
  const text = requestCaptureText(request)
  const variables = [
    { name: 'token', start: text.indexOf('FICTIONAL_HEADER_SECRET'), length: 'FICTIONAL_HEADER_SECRET'.length }
  ]
  assert.equal(validRequestVariableMap(text, variables), true)
  await store.add(scope, id(14), { ...capture(now), request: { ...request, variables } }, authorize)
  assert.deepEqual((await store.get(scope, id(14), authorize))?.request.variables, variables)
  await store.add(scope, id(15), { ...capture(now), request: { ...request, variables: [] } }, authorize)
  assert.deepEqual((await store.get(scope, id(15), authorize))?.request.variables, [])
  const savedKey = [...storage.values.keys()].find((key) => key.endsWith(`.${id(14)}`))
  assert.ok(savedKey)
  const saved = storage.values.get(savedKey!) as { request: Record<string, unknown> }
  saved.request.variables = [{ name: 'token', start: -1, length: 2 }]
  storage.values.set(savedKey!, saved)
  const index = storage.values.get('http-history.v1.index') as { workspaces: Array<{ entries: Array<{ bytes: number }> }> }
  const meta = index.workspaces.flatMap((workspace) => workspace.entries).find((entry) => entry.id === id(14))
  assert.ok(meta)
  meta!.bytes = new TextEncoder().encode(JSON.stringify(saved)).byteLength
  storage.values.set('http-history.v1.index', index)
  assert.equal((await store.get(scope, id(14), authorize))?.request.variables, undefined)
  assert.equal(validRequestVariableMap(text, [{ name: 'token', start: 0, length: text.length + 1 }]), false)
})

test('a failed History index update preserves the original HTTP capture without partial handler output', async () => {
  const storage = memoryStorage()
  let failIndex = false
  const wrapped = {
    ...storage,
    async set(key: string, value: Parameters<typeof storage.set>[1]) {
      if (failIndex && key === 'http-history.v1.index') throw new Error('PRIVATE_STORAGE_DETAIL')
      await storage.set(key, value)
    }
  }
  const now = 1_800_000_000_000
  const store = createHttpHistoryStore(wrapped, () => now)
  await store.add(scope, id(13), capture(now), authorize)
  failIndex = true
  await assert.rejects(store.saveHandlerOutput(scope, id(13), handlerOutput, authorize),
    (error: Error) => error instanceof HistoryStoreError && error.code === 'unavailable' &&
      !error.message.includes('PRIVATE_STORAGE_DETAIL'))
  const detail = await createHttpHistoryStore(storage, () => now).get(scope, id(13), authorize)
  assert.deepEqual(detail?.response, response)
  assert.equal(detail?.handlerOutput, undefined)
})

test('the exact 30-day boundary expires entries and startup cleanup removes their bodies', async () => {
  const storage = memoryStorage()
  const completedAt = 1_800_000_000_000
  let now = completedAt + HTTP_HISTORY_RETENTION_MS - 1
  const store = createHttpHistoryStore(storage, () => now)
  await store.add(scope, id(5), capture(completedAt), authorize)
  assert.equal((await store.list(scope, authorize)).length, 1)
  now++
  assert.deepEqual(await store.list(scope, authorize), [])
  assert.equal([...storage.values.keys()].some((key) => key.startsWith('http-history.v1.entry.')), false)
  assert.equal(storage.values.has('http-history.v1.index'), false)
})

test('the 50-entry workspace limit evicts the oldest execution with a stable tie-break', async () => {
  const storage = memoryStorage()
  const now = 1_800_000_000_000
  const store = createHttpHistoryStore(storage, () => now)
  for (let number = 1; number <= HTTP_HISTORY_MAX_PER_WORKSPACE + 1; number++) {
    assert.equal(await store.add(scope, id(number), capture(now), authorize), true)
  }
  const entries = await store.list(scope, authorize)
  assert.equal(entries.length, HTTP_HISTORY_MAX_PER_WORKSPACE)
  assert.equal(entries.some((entry) => entry.id === id(1)), false)
  assert.equal(await store.get(scope, id(1), authorize), null)
  assert.equal([...storage.values.keys()].filter((key) => key.startsWith('http-history.v1.entry.')).length, HTTP_HISTORY_MAX_PER_WORKSPACE)
})

test('Clear History deletes only the active workspace and leaves unrelated and legacy keys alone', async () => {
  const storage = memoryStorage()
  storage.values.set('responses.v1.legacy', { keep: true })
  const store = createHttpHistoryStore(storage, () => 1_800_000_000_000)
  await store.add(scope, id(6), capture(1_800_000_000_000), authorize)
  await store.add(otherScope, id(7), capture(1_800_000_000_000), authorize)

  assert.deepEqual(await store.clear(scope, authorize), { cleared: 1, cleanupIncomplete: false })
  assert.deepEqual(await store.list(scope, authorize), [])
  assert.equal((await store.get(otherScope, id(7), authorize))?.id, id(7))
  assert.deepEqual(storage.values.get('responses.v1.legacy'), { keep: true })
})

test('a failed index write does not replace prior entries or leave the unindexed capture', async () => {
  const storage = memoryStorage()
  let failIndex = false
  const wrapped = {
    ...storage,
    async set(key: string, value: Parameters<typeof storage.set>[1]) {
      if (failIndex && key === 'http-history.v1.index') throw new Error('PRIVATE_STORAGE_DETAIL')
      await storage.set(key, value)
    }
  }
  const store = createHttpHistoryStore(wrapped, () => 1_800_000_000_000)
  await store.add(scope, id(8), capture(1_800_000_000_000), authorize)
  failIndex = true
  await assert.rejects(store.add(scope, id(9), capture(1_800_000_000_001), authorize),
    (error: Error) => error instanceof HistoryStoreError && error.code === 'unavailable' &&
      !error.message.includes('PRIVATE_STORAGE_DETAIL'))
  assert.deepEqual((await store.list(scope, authorize)).map((entry) => entry.id), [id(8)])
  assert.equal([...storage.values.keys()].filter((key) => key.startsWith('http-history.v1.entry.')).length, 1)
})

test('scope is revalidated after queued work waits and stale operations cannot write', async () => {
  const storage = memoryStorage()
  let release!: () => void
  let entered!: () => void
  let block = true
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const wrapped = {
    ...storage,
    async get(key: string) {
      if (block && key === 'http-history.v1.index') {
        block = false
        entered()
        await gate
      }
      return storage.get(key)
    }
  }
  const store = createHttpHistoryStore(wrapped, () => 1_800_000_000_000)
  const reading = store.list(scope, authorize)
  await started
  let active = true
  const stale = store.add(scope, id(10), capture(1_800_000_000_000), async () => {
    if (!active) throw new Error('scope changed')
  })
  active = false
  release()
  await reading
  await assert.rejects(stale, (error: Error) => error instanceof HistoryStoreError && error.code === 'scope_changed')
  assert.equal(storage.values.has('http-history.v1.index'), false)
  assert.equal([...storage.values.keys()].some((key) => key.startsWith('http-history.v1.entry.')), false)
})

test('failed body deletion leaves an unlisted orphan that maintenance removes without restoring it', async () => {
  const storage = memoryStorage()
  let failDelete = false
  const wrapped = {
    ...storage,
    async delete(key: string) {
      if (failDelete && key.startsWith('http-history.v1.entry.')) throw new Error('PRIVATE_STORAGE_DETAIL')
      await storage.delete(key)
    }
  }
  const store = createHttpHistoryStore(wrapped, () => 1_800_000_000_000)
  await store.add(scope, id(11), capture(1_800_000_000_000), authorize)
  failDelete = true
  assert.deepEqual(await store.clear(scope, authorize), { cleared: 1, cleanupIncomplete: true })
  assert.deepEqual(await store.list(scope, authorize), [])
  failDelete = false
  await createHttpHistoryStore(storage, () => 1_800_000_000_000).cleanup()
  assert.equal([...storage.values.keys()].some((key) => key.startsWith('http-history.v1.entry.')), false)
  assert.deepEqual(await createHttpHistoryStore(storage, () => 1_800_000_000_000).list(scope, authorize), [])
})

test('corrupt storage fails closed without exposing stored values', async () => {
  const storage = memoryStorage()
  storage.values.set('http-history.v1.index', { token: 'PRIVATE_FRAGMENT' })
  const store = createHttpHistoryStore(storage)
  await assert.rejects(store.list(scope, authorize), (error: Error) =>
    error instanceof HistoryStoreError && !error.message.includes('PRIVATE_FRAGMENT'))
})

test('an index exceeding the global byte budget fails closed', async () => {
  const storage = memoryStorage()
  storage.values.set('http-history.v1.index', {
    version: 1,
    workspaces: Array.from({ length: HTTP_HISTORY_MAX_WORKSPACES }, (_, index) => ({
      scope: index.toString(16).padStart(64, '0'),
      updatedAt: 1_800_000_000_000,
      entries: [{
        id: id(index + 20), completedAt: 1_800_000_000_000, method: 'GET',
        status: 200, truncated: false, bytes: HTTP_HISTORY_MAX_ENTRY_BYTES
      }]
    }))
  })
  const store = createHttpHistoryStore(storage)
  await assert.rejects(store.list(scope, authorize), (error: Error) =>
    error instanceof HistoryStoreError && error.code === 'unavailable')
})
