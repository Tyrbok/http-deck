import { assert, test } from 'orca/testing'
import { createResponseStore, MAX_SAVED_BYTES, MAX_SAVED_RESPONSES, RESPONSE_RETENTION_MS } from './responses'
import { memoryStorage, response } from '../tests/response-fixture'

test('response cache is memory-only and isolated by caller without an explicit id', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  await store.save('one', null, response)
  assert.deepEqual((await store.read('one')).snapshot?.result, response.result)
  assert.equal((await store.read('two')).snapshot, null)
  assert.equal((await createResponseStore(storage).read('one')).snapshot, null)
  assert.deepEqual(storage.writes, [])
})

test('explicit ids restore across frames, but identical request content never merges different ids', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  await store.save('one', 'project/a', response)
  assert.deepEqual((await store.read('two', 'project/a')).snapshot?.result, response.result)
  assert.equal((await store.read('two', 'project/b')).snapshot, null)
  assert.deepEqual((await createResponseStore(storage).read('one', 'project/a')).snapshot?.result, response.result)
  assert.equal(storage.writes.length, 1)
})

test('responses persist automatically with hashes, never the request source or authorization', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  const saved = await store.save('one', 'project/a', response)
  const restored = await createResponseStore(storage).read('other', 'project/a')
  assert.deepEqual(restored.snapshot, saved.snapshot)
  assert.equal(storage.values.size, 1)
  const json = JSON.stringify([...storage.values.values()])
  assert.equal(json.includes('request-secret'), false)
  assert.equal(json.includes('https://example.com'), false)
  assert.equal(store.matches(response.source, restored.snapshot!.requestHash), true)
  assert.equal(store.matches('GET https://example.com/changed', restored.snapshot!.requestHash), false)
  await store.save('one', 'project/a', { ...response, index: 1, title: 'Second' })
  assert.equal(storage.values.size, 1)
  assert.equal((await createResponseStore(storage).read('other', 'project/a')).snapshot?.index, 1)
})

test('Clear deletes the complete persisted set and later executions save automatically', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  await store.save('one', 'project/a', response)
  await store.clear('one', 'project/a')
  assert.deepEqual(await createResponseStore(storage).read('two', 'project/a'), { snapshot: null, entries: [] })
  assert.equal(storage.values.size, 0)
  await store.save('one', 'project/a', response)
  assert.deepEqual((await createResponseStore(storage).read('one', 'project/a')).snapshot?.result, response.result)
})

test('a pending save cannot resurrect a response after Clear or cleanup', async () => {
  for (const action of ['clear', 'cleanup']) {
    const storage = memoryStorage()
    let now = Date.now()
    const store = createResponseStore(storage, () => now)
    let release!: () => void
    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    const set = storage.set
    let first = true
    storage.set = async (key, value) => {
      if (first) {
        first = false
        started()
        await new Promise<void>((resolve) => { release = resolve })
      }
      await set(key, value)
    }
    const saving = store.save('one', 'project/a', response)
    await entered
    now += RESPONSE_RETENTION_MS
    const removing = action === 'clear' ? store.clear('two', 'project/a') : store.cleanup()
    release()
    await saving
    await removing
    const restored = await createResponseStore(storage).read('three', 'project/a')
    assert.equal(restored.snapshot, null)
    assert.equal(storage.values.size, 0)
  }
})

test('storage write failures retain the new response in memory and report that disk is stale', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  storage.set = async () => { throw new Error('sensitive storage error') }
  const result = await store.save('one', 'project/a', response)
  assert.equal(result.storageError, true)
  assert.deepEqual(result.snapshot?.result, response.result)
  assert.equal((await store.read('one', 'project/a')).storageError, true)
  storage.delete = async () => { throw new Error('sensitive storage error') }
  await assert.rejects(store.clear('one', 'project/a'))
  assert.deepEqual((await store.read('one', 'project/a')).snapshot?.result, response.result)
})

test('corrupt records and invalid bridge inputs never become a response', async () => {
  const storage = memoryStorage()
  await createResponseStore(storage).save('one', 'corrupt', response)
  storage.values.set([...storage.values.keys()][0], { version: 99, remember: true, snapshot: {} })
  const store = createResponseStore(storage)
  await assert.rejects(store.read('one', 'corrupt'))
  await assert.rejects(store.save('one', 'bad key', response))
  await assert.rejects(store.save('one', 'valid', { ...response, source: undefined } as never))
  await assert.rejects(store.save('one', 'valid', { ...response, index: -1 }))
  await assert.rejects(store.save('one', 'valid', { ...response, title: 'x'.repeat(513) }))
  await assert.rejects(store.save('one', 'valid', { ...response, result: { ...response.result, body: 'x'.repeat(100000) } } as never))
  assert.equal(store.matches('x'.repeat(50000), 'anything'), false)
  assert.equal(storage.writes.length, 1)
  await store.clear('one', 'corrupt')
  assert.equal(storage.values.size, 0)
})

test('large bounded pre-request fingerprints remain valid cache identities without saving their source', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  const identity = JSON.stringify(['GET https://example.test', 'x'.repeat(60 * 1024), { token: 'value' }])
  const result = await store.save('panel', null, { ...response, source: identity })
  assert.equal(result.snapshot?.requestHash?.length, 64)
  assert.deepEqual(await store.identify([identity]), [result.snapshot?.requestHash])
  assert.deepEqual(storage.writes, [])
})

test('automatic persistence purges the oldest file at the 32-file bound and memory eviction reloads saved entries', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  for (let index = 0; index < 32; index++) await store.save('one', `id-${index}`, response)
  await store.save('one', 'id-0', response)
  await store.save('one', 'overflow', response)
  assert.equal(storage.values.size, 32)
  assert.equal((await store.read('one', 'id-1')).snapshot, null)
  assert.equal((await createResponseStore(storage).read('one', 'id-1')).snapshot, null)
  for (let index = 0; index < 70; index++) await store.save(`panel-${index}`, null, response)
  assert.deepEqual((await store.read('new', 'id-0')).snapshot?.result, response.result)
  await store.save('one', 'overflow', response)
  assert.equal(storage.values.size, 32)
})

test('stored results preserve literal empty/truncated bodies and transport errors, dropping extra fields', async () => {
  for (const result of [
    { ok: true as const, status: 200, statusText: 'OK', durationMs: 1, headers: [] as [string, string][], body: '', truncated: false },
    { ok: true as const, status: 200, statusText: 'OK', durationMs: 1, headers: [] as [string, string][], body: ' \r\n<untrusted>\n', truncated: true },
    { ok: false as const, code: 'timeout' as const, message: 'The request timed out.' }
  ]) {
    const storage = memoryStorage()
    const store = createResponseStore(storage)
    await store.save('one', 'literal', { ...response, result: { ...result, unexpected: 'request-secret' } } as never)
    const restored = await createResponseStore(storage).read('new', 'literal')
    assert.deepEqual(restored.snapshot?.result, result)
    assert.equal(JSON.stringify([...storage.values.values()]).includes('request-secret'), false)
  }
})

test('each card keeps its latest result, summaries exclude bodies and individual reads survive worker recreation', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  const first = { ...response, cardSource: 'first card' }
  const second = { ...response, index: 1, cardSource: 'second card', result: { ok: false as const, code: 'timeout' as const, message: 'Timed out.' } }
  await store.save('one', 'cards', first)
  await store.save('one', 'cards', second)
  const replacement = await store.save('one', 'cards', { ...first, result: { ...response.result, body: 'latest body' } as typeof response.result })
  assert.equal(replacement.entries.length, 2)
  assert.equal(JSON.stringify(replacement.entries).includes('latest body'), false)
  const fresh = createResponseStore(storage)
  const restored = await fresh.read('two', 'cards')
  assert.deepEqual(restored.entries, replacement.entries)
  assert.equal(restored.entries[0].status, null)
  assert.equal(restored.entries[1].status, 500)
  assert.deepEqual((await fresh.get('two', 'cards', restored.entries[0].cardHash!))?.result, second.result)
  assert.deepEqual((await fresh.get('two', 'cards', restored.entries[1].cardHash!))?.result, replacement.snapshot?.result)
  assert.equal(await fresh.get('two', 'other', restored.entries[0].cardHash!), null)
  await assert.rejects(fresh.get('two', 'cards', '../secret'))
  await assert.rejects(fresh.save('two', 'cards', { ...first, cardSource: 42 } as never))
  assert.throws(() => fresh.identify(['x'.repeat(512 * 1024 + 1)]))
})

test('legacy single-response and multi-card records migrate without storing request text', async () => {
  for (const version of [1, 2]) {
    const storage = memoryStorage()
    const store = createResponseStore(storage)
    const saved = await store.save('one', 'legacy', response)
    const key = [...storage.values.keys()][0]
    storage.values.set(key, { version, remember: true, ...(version === 1 ? { snapshot: saved.snapshot } : { snapshots: [saved.snapshot] }) } as never)
    const fresh = createResponseStore(storage)
    const restored = await fresh.read('two', 'legacy')
    assert.deepEqual(restored.snapshot, saved.snapshot)
    assert.equal(restored.entries.length, 1)
    assert.deepEqual(await fresh.get('two', 'legacy', 'legacy:0'), saved.snapshot)
    await fresh.save('two', 'legacy', { ...response, cardSource: 'identity' })
    assert.equal((await fresh.read('two', 'legacy')).entries.length, 1)
    assert.equal((storage.values.get(key) as { version: number }).version, 3)
    assert.equal(JSON.stringify(storage.values.get(key)).includes('request-secret'), false)
  }
})

test('count and encoded-byte bounds purge oldest responses without shortening the retained body', async () => {
  for (const large of [false, true]) {
    const storage = memoryStorage()
    const store = createResponseStore(storage)
    for (let index = 0; index <= MAX_SAVED_RESPONSES; index++) {
      await store.save('one', 'bounded', {
        ...response, index, cardSource: `card-${index}`,
        result: { ok: true, status: 200, statusText: 'OK', durationMs: 1, headers: [], body: large ? '\u0000'.repeat(96 * 1024) : `${index}`, truncated: false }
      })
    }
    const record = await createResponseStore(storage).read('new', 'bounded')
    assert.equal(record.entries.length, large ? 1 : MAX_SAVED_RESPONSES)
    assert.equal(record.entries.some((entry) => entry.index === 0), false)
    assert.equal(record.snapshot?.index, MAX_SAVED_RESPONSES)
    assert.ok(record.snapshot?.result.ok)
    assert.equal(record.snapshot.result.body, large ? '\u0000'.repeat(96 * 1024) : `${MAX_SAVED_RESPONSES}`)
    const persisted = [...storage.values.values()][0] as { snapshots: unknown[] }
    assert.ok(new TextEncoder().encode(JSON.stringify(persisted.snapshots)).length <= MAX_SAVED_BYTES)
  }
})

test('purging files leaves other namespaces alone and a later execution cannot resurrect older cached cards', async () => {
  const storage = memoryStorage()
  storage.values.set('environment-selection.preference', 'untouched')
  const store = createResponseStore(storage)
  for (let index = 0; index < 32; index++) await store.save('one', `file-${index}`, response)
  await store.save('one', 'new-file', response)
  assert.equal((await store.read('one', 'file-0')).snapshot, null)
  await store.save('one', 'file-0', { ...response, index: 1 })
  assert.deepEqual((await createResponseStore(storage).read('new', 'file-0')).entries.map((entry) => entry.index), [1])
  assert.equal(storage.values.get('environment-selection.preference'), 'untouched')
  assert.equal(storage.values.size, 33)
})

test('failed file purging reports a storage error while keeping the successful automatic save', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  for (let index = 0; index < 32; index++) await store.save('one', `file-${index}`, response)
  storage.delete = async () => { throw new Error('private storage failure') }
  const record = await store.save('one', 'overflow', response)
  assert.equal(record.storageError, true)
  assert.deepEqual((await createResponseStore(storage).read('new', 'overflow')).snapshot?.result, response.result)
  // A later successful update retries the purge and restores the bound.
  storage.delete = async (key) => { storage.values.delete(key) }
  assert.equal((await store.save('one', 'overflow', response)).storageError, undefined)
  assert.equal(storage.values.size, 32)
})

test('each response expires at 30 days from execution; reading or saving another card does not extend its life', async () => {
  const storage = memoryStorage()
  let now = Date.now()
  const store = createResponseStore(storage, () => now)
  const first = await store.save('one', 'expiry', { ...response, cardSource: 'first' })
  const hash = first.snapshot!.cardHash!
  now += RESPONSE_RETENTION_MS - 1
  assert.ok(await store.get('one', 'expiry', hash))
  await store.save('one', 'expiry', { ...response, index: 1, cardSource: 'second' })
  now++
  assert.equal(await store.get('one', 'expiry', hash), null)
  assert.deepEqual((await store.read('one', 'expiry')).entries.map((entry) => entry.index), [1])
  // Worker recreation also removes expired bodies physically without opening their card.
  const fresh = createResponseStore(storage, () => now)
  assert.deepEqual((await fresh.read('two', 'expiry')).entries.map((entry) => entry.index), [1])
  const persisted = [...storage.values.values()][0] as { snapshots: { index: number }[] }
  assert.deepEqual(persisted.snapshots.map((saved) => saved.index), [1])
})

test('cleanup expires unopened identities and anonymous memory, preserving recent results and unrelated keys', async () => {
  const storage = memoryStorage()
  storage.values.set('environment-selection.preference', 'keep')
  let now = Date.now()
  const store = createResponseStore(storage, () => now)
  await store.save('one', 'old', response)
  await store.save('anonymous', null, response)
  now += RESPONSE_RETENTION_MS / 2
  await store.save('one', 'recent', response)
  now += RESPONSE_RETENTION_MS / 2
  await store.cleanup()
  assert.equal((await store.read('one', 'old')).snapshot, null)
  assert.equal((await store.read('anonymous')).snapshot, null)
  assert.equal(storage.values.size, 2)
  assert.equal(storage.values.get('environment-selection.preference'), 'keep')
  assert.ok((await createResponseStore(storage, () => now).read('two', 'recent')).snapshot)
  now += RESPONSE_RETENTION_MS / 2
  await createResponseStore(storage, () => now).cleanup()
  assert.equal(storage.values.size, 1)
})

test('failed cleanup never returns expired results, retries deletions and continues cleaning other files', async () => {
  const storage = memoryStorage()
  let now = Date.now()
  const store = createResponseStore(storage, () => now)
  await store.save('one', 'first', response)
  await store.save('one', 'second', response)
  now += RESPONSE_RETENTION_MS
  const remove = storage.delete
  const blocked = [...storage.values.keys()][0]
  storage.delete = async (key) => {
    if (key === blocked) throw new Error('sensitive cleanup failure')
    await remove(key)
  }
  await assert.rejects(store.cleanup(), /Response storage is unavailable/)
  assert.equal(storage.values.size, 1)
  const fresh = createResponseStore(storage, () => now)
  const record = await fresh.read('two', 'first')
  assert.equal(record.snapshot, null)
  assert.equal(record.storageError, true)
  assert.equal(await fresh.get('two', 'first', 'legacy:0'), null)
  storage.delete = remove
  await fresh.cleanup()
  assert.equal(storage.values.size, 0)
})

test('legacy expired results and empty opt-in records are deleted during cleanup', async () => {
  const storage = memoryStorage()
  let now = Date.now()
  const store = createResponseStore(storage, () => now)
  const saved = await store.save('one', 'legacy-expiry', response)
  const key = [...storage.values.keys()][0]
  for (const value of [
    { version: 1, remember: true, snapshot: saved.snapshot },
    { version: 2, remember: true, snapshots: [saved.snapshot] },
    { version: 1, remember: true, snapshot: null }
  ]) {
    storage.values.set(key, value as never)
    now = saved.snapshot!.completedAt + RESPONSE_RETENTION_MS
    await createResponseStore(storage, () => now).cleanup()
    assert.equal(storage.values.size, 0)
  }
})

test('@no-log responses stay in memory and cannot leak to disk when another card saves or maintenance runs', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  const privateResponse = {
    ...response, cardSource: 'private', source: '# @no-log\nGET https://example.test/private',
    result: { ...response.result, body: 'FAKE_SENSITIVE_RESPONSE' } as typeof response.result
  }
  const privateRecord = await store.save('one', 'mixed', privateResponse)
  assert.deepEqual(privateRecord.snapshot?.result, privateResponse.result)
  assert.equal(storage.values.size, 0)
  await store.save('two', 'mixed', { ...response, index: 1, cardSource: 'public' })
  await store.cleanup()
  assert.equal((await store.read('one', 'mixed')).entries.length, 2)
  assert.equal(JSON.stringify([...storage.values.values()]).includes('FAKE_SENSITIVE_RESPONSE'), false)
  const restored = await createResponseStore(storage).read('new', 'mixed')
  assert.deepEqual(restored.entries.map((entry) => entry.index), [1])
  assert.deepEqual((await store.get('two', 'mixed', privateRecord.snapshot!.cardHash!))?.result, privateResponse.result)
})

test('@no-log replaces an existing persisted card with memory only, and normal executions can persist again', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  await store.save('one', 'privacy', { ...response, cardSource: 'card' })
  await store.save('one', 'privacy', { ...response, cardSource: 'card', source: '// @no-log\nGET https://example.test/private' })
  assert.equal(storage.values.size, 0)
  assert.ok((await store.read('one', 'privacy')).snapshot)
  assert.equal((await createResponseStore(storage).read('new', 'privacy')).snapshot, null)
  await store.save('one', 'privacy', { ...response, cardSource: 'card' })
  assert.ok((await createResponseStore(storage).read('new', 'privacy')).snapshot)
})

test('a failed @no-log deletion reports the stale disk result and a later save retries without persisting the private body', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  await store.save('one', 'privacy-retry', { ...response, cardSource: 'card' })
  const remove = storage.delete
  storage.delete = async () => { throw new Error('sensitive deletion failure') }
  const saved = await store.save('one', 'privacy-retry', {
    ...response, cardSource: 'card', source: '# @no-log\nGET https://example.test/private',
    result: { ...response.result, body: 'FAKE_PRIVATE_BODY' } as typeof response.result
  })
  assert.equal(saved.storageError, true)
  assert.equal(saved.snapshot?.noLog, true)
  assert.equal(JSON.stringify([...storage.values.values()]).includes('FAKE_PRIVATE_BODY'), false)
  storage.delete = remove
  await store.save('one', 'privacy-retry', { ...response, index: 1, cardSource: 'public' })
  const restored = await createResponseStore(storage).read('new', 'privacy-retry')
  assert.deepEqual(restored.entries.map((entry) => entry.index), [1])
  assert.equal(JSON.stringify([...storage.values.values()]).includes('FAKE_PRIVATE_BODY'), false)
})
