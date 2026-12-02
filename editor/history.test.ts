import { assert, mockEditorHost, test } from 'orca/testing'
import { createController } from './controller'
import { createResponseStore } from '../src/responses'
import { memoryStorage, response } from '../tests/response-fixture'
import type { ResponseHistory } from './history'
import { outcome } from './response-cards'

const source = '### Users\nGET https://example.com/users\n\n### Other\nGET https://example.com/other'
const answer = response.result

function history(store = createResponseStore(memoryStorage()), panel = 'editor-one'): ResponseHistory {
  return {
    read: (id) => store.read(panel, id),
    save: (id, input) => store.save(panel, id, input),
    clear: (id) => store.clear(panel, id),
    matches: async (text, hash) => store.matches(text, hash),
    get: (id, key) => store.get(panel, id, key),
    identify: async (sources) => store.identify(sources)
  }
}

test('recreating an editor restores the latest card from memory without running or editing', async () => {
  const cache = history()
  const host = mockEditorHost({ text: source })
  let calls = 0
  const run = async () => { calls++; return answer }
  const first = createController(host.orca.document!, run, () => {}, undefined, cache)
  await host.orca.document!.get()
  await first.settled()
  await first.run(1)
  const completedAt = first.state.completedAt
  first.dispose()
  const second = createController(host.orca.document!, run, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await second.settled()
    assert.equal(second.state.result?.ok, true)
    assert.deepEqual(second.state.result, answer)
    assert.equal(second.state.responseFor, 1)
    assert.equal(second.state.responseTitle, 'Other')
    assert.equal(second.state.completedAt, completedAt)
    assert.equal(second.state.stale, false)
    assert.equal(second.state.running, false)
    assert.equal(calls, 1)
    assert.deepEqual(host.edits, [])
  } finally {
    second.dispose()
    host.dispose()
  }
})

test('worker recreation does not restore responses from disk or run HTTP', async () => {
  const storage = memoryStorage()
  const host = mockEditorHost({ text: source })
  let controller = createController(host.orca.document!, async () => answer, () => {}, undefined, history(createResponseStore(storage)))
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    controller.dispose()
    controller = createController(host.orca.document!, async () => { throw new Error('Must not run') }, () => {}, undefined, history(createResponseStore(storage), 'new-editor'))
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.result, null)
    await controller.clearResponse()
    assert.equal(controller.state.result, null)
    controller.dispose()
    controller = createController(host.orca.document!, async () => answer, () => {}, undefined, history(createResponseStore(storage)))
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.result, null)
    assert.equal(storage.values.size, 0)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Source changes preserve the previous result and title but mark changed or removed requests stale', async () => {
  const host = mockEditorHost({ text: source })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, history())
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(1)
    host.replace(source.replace('/other', '/changed').replace('### Other', '### Renamed'))
    await host.orca.document!.get()
    await controller.settled()
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.stale, true)
    assert.equal(controller.state.responseTitle, 'Other')
    host.replace(source)
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.stale, false)
    host.replace('GET https://example.com')
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.stale, true)
    assert.deepEqual(controller.state.result, answer)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Clear removes both the displayed and memory-cached result', async () => {
  const storage = memoryStorage()
  const cache = history(createResponseStore(storage))
  const host = mockEditorHost({ text: source })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    await controller.clearResponse()
    assert.equal(controller.state.result, null)
    assert.equal(controller.state.completedAt, null)
    assert.equal(controller.state.responseFor, null)
    assert.equal((await createResponseStore(storage).read('new', 'test/users')).snapshot, null)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('session caching never requires a document identity or writes to disk', async () => {
  const storage = memoryStorage()
  const host = mockEditorHost({ text: 'GET https://example.com' })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, history(createResponseStore(storage)))
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    assert.equal(controller.state.responseId, null)
    assert.deepEqual(storage.writes, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('@no-log survives selection in memory but never restores from disk or changes Source', async () => {
  const storage = memoryStorage()
  const host = mockEditorHost({ text: source.replace('GET https://example.com/users', '# @no-log\nGET https://example.com/users') })
  let calls = 0
  let controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, history(createResponseStore(storage)))
  try {
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(calls, 0)
    await controller.run(0)
    assert.equal(controller.state.responseNoLog, true)
    assert.equal(storage.values.size, 0)
    await controller.run(1)
    assert.equal(controller.state.responseNoLog, false)
    await controller.select(0)
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.responseNoLog, true)
    controller.dispose()
    controller = createController(host.orca.document!, async () => { throw new Error('Must not run') }, () => {}, undefined, history(createResponseStore(storage)))
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.responseTitle, '')
    assert.equal(controller.state.responseNoLog, false)
    await controller.select(0)
    assert.equal(controller.state.result, null)
    assert.equal(calls, 2)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('adding @no-log never executes on edit and all responses remain memory-only', async () => {
  const storage = memoryStorage()
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, history(createResponseStore(storage)))
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    await controller.run(1)
    host.replace(source.replace('GET https://example.com/users', '# @no-log\nGET https://example.com/users'))
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(calls, 2)
    assert.equal((await createResponseStore(storage).read('new', 'test/users')).entries.length, 0)
    await controller.run(0)
    const restored = await createResponseStore(storage).read('new', 'test/users')
    assert.deepEqual(restored.entries, [])
    assert.equal(controller.state.responseNoLog, true)
    assert.equal(calls, 3)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('late restoration cannot override a newer Source revision', async () => {
  const cache = history()
  await cache.save(null, { ...response, source: 'GET https://example.com/users', title: 'Users' })
  const original = cache.read
  let finish!: () => void
  let started!: () => void
  const entered = new Promise<void>((resolve) => { started = resolve })
  let firstRead = true
  cache.read = async (id) => {
    const record = await original(id)
    if (firstRead) {
      firstRead = false
      started()
      await new Promise<void>((resolve) => { finish = resolve })
    }
    return record
  }
  const host = mockEditorHost({ text: source })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    const pending = controller.settled()
    await entered
    host.replace('GET https://different.test')
    await host.orca.document!.get()
    await controller.settled()
    finish()
    await pending
    assert.equal(controller.state.responseId, null)
    assert.equal(controller.state.stale, true)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('closing during execution cannot cache a late response', async () => {
  const cache = history()
  const host = mockEditorHost({ text: source })
  let finish!: (result: typeof answer) => void
  const controller = createController(host.orca.document!, () => new Promise((resolve) => { finish = resolve }), () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    const pending = controller.run()
    controller.dispose()
    finish(answer)
    await pending
    assert.equal((await cache.read(null)).snapshot, null)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('storage errors preserve the response and do not falsely confirm clearing', async () => {
  const cache = history()
  const host = mockEditorHost({ text: source })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    cache.clear = async () => { throw new Error('sensitive storage failure') }
    await controller.clearResponse()
    assert.deepEqual(controller.state.result, answer)
    assert.ok(controller.state.historyMessage.includes('not been removed'))
    assert.equal(controller.state.historyMessage.includes('sensitive'), false)
    assert.equal(controller.state.historyBusy, false)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('HTTP completion disables Cancel while saving and blocks new runs until the cache settles', async () => {
  const cache = history()
  const save = cache.save
  let finish!: () => void
  let started!: () => void
  const entered = new Promise<void>((resolve) => { started = resolve })
  cache.save = async (id, input) => {
    started()
    await new Promise<void>((resolve) => { finish = resolve })
    return save(id, input)
  }
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    const pending = controller.run()
    await entered
    assert.equal(controller.state.running, false)
    assert.equal(controller.state.historyBusy, true)
    assert.deepEqual(controller.state.result, answer)
    controller.cancel()
    await controller.run(1)
    assert.equal(calls, 1)
    finish()
    await pending
    assert.equal(controller.state.historyBusy, false)
    assert.deepEqual(controller.state.result, answer)
    assert.deepEqual((await cache.read(null)).snapshot?.result, answer)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('restore failures never send a request or expose host errors and allow an explicit Run', async () => {
  const cache = history()
  cache.read = async () => { throw new Error('sensitive host error') }
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(calls, 0)
    assert.equal(controller.state.historyReady, true)
    assert.equal(controller.state.historyMessage.includes('sensitive'), false)
    await controller.run()
    assert.equal(calls, 1)
    assert.equal(controller.state.historyMessage, '')
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('a failed Clear invalidates late clipboard feedback without leaving Copy stuck', async () => {
  const cache = history()
  cache.clear = async () => { throw new Error('storage unavailable') }
  const host = mockEditorHost({ text: source })
  let finish!: () => void
  const controller = createController(host.orca.document!, async () => answer, () => {},
    () => new Promise<void>((resolve) => { finish = resolve }), cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    const copying = controller.copy()
    await controller.clearResponse()
    finish()
    await copying
    assert.equal(controller.state.copyStatus, 'idle')
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.historyBusy, false)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('selecting previously run cards recalls their own results and previews without HTTP or edits', async () => {
  const host = mockEditorHost({ text: source })
  const calls: string[] = []
  const controller = createController(host.orca.document!, async (text) => {
    calls.push(text)
    return { ...answer, ok: true, status: calls.length === 1 ? 201 : 404, body: text } as typeof answer
  }, () => {}, undefined, history())
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    const first = controller.state.result
    const firstPreview = controller.state.requestPreview
    await controller.run(1)
    const second = controller.state.result
    const secondPreview = controller.state.requestPreview
    assert.equal(outcome(controller.state.responses[0]), 'success')
    assert.equal(outcome(controller.state.responses[1]), 'error')
    await controller.select(0)
    assert.deepEqual(controller.state.result, first)
    assert.equal(controller.state.requestPreview, firstPreview)
    await controller.select(1)
    assert.deepEqual(controller.state.result, second)
    assert.equal(controller.state.requestPreview, secondPreview)
    assert.equal(controller.state.responseFor, 1)
    assert.equal(calls.length, 2)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('all cached cards restore within the same worker and load bodies only when selected', async () => {
  const storage = memoryStorage()
  const host = mockEditorHost({ text: source })
  const store = createResponseStore(storage)
  let controller = createController(host.orca.document!, async (text) => ({ ...answer, body: text } as typeof answer), () => {}, undefined, history(store))
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    const first = controller.state.result
    await controller.run(1)
    const second = controller.state.result
    controller.dispose()
    const cache = history(store)
    let gets = 0
    const get = cache.get
    cache.get = async (id, key) => { gets++; return get(id, key) }
    controller = createController(host.orca.document!, async () => { throw new Error('Must not run') }, () => {}, undefined, cache)
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(gets, 0)
    assert.deepEqual(controller.state.result, second)
    assert.equal(controller.state.responses.filter(Boolean).length, 2)
    await controller.select(0)
    assert.equal(gets, 1)
    assert.deepEqual(controller.state.result, first)
    assert.equal(controller.state.requestPreview, null)
    await controller.select(1)
    await controller.select(0)
    assert.equal(gets, 1)
    await controller.select(1)
    assert.deepEqual(controller.state.result, second)
    await controller.clearResponse()
    assert.equal(storage.values.size, 0)
    assert.deepEqual(controller.state.responses, [])
    await controller.select(0)
    assert.equal(controller.state.result, null)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('reordered unambiguous cards retain their results; changed and duplicate cards never inherit another result', async () => {
  const first = '### First\nGET https://example.test/first\n\n'
  const second = '### Second\nGET https://example.test/second\n\n'
  const prefix = '# Card reordering fixture\n'
  const end = '###\n'
  const host = mockEditorHost({ text: prefix + first + second + end })
  const controller = createController(host.orca.document!, async (text) => ({ ...answer, body: text } as typeof answer), () => {}, undefined, history())
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    const result = controller.state.result
    host.replace(prefix + second + first + end)
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.responses[0], undefined)
    assert.equal(controller.state.responses[1]?.stale, false)
    assert.equal(controller.state.responseFor, 1)
    await controller.select(1)
    assert.deepEqual(controller.state.result, result)
    host.replace(prefix + second + first.replace('/first', '/changed') + end)
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.responses[1], undefined)
    assert.equal(controller.state.stale, true)
    await controller.select(1)
    assert.equal(controller.state.result, null)
    host.replace(prefix + first + first + end)
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    await controller.run(1)
    host.replace(prefix + first + end)
    await host.orca.document!.get()
    await controller.settled()
    // Neither deleted duplicate may be assigned to the remaining card.
    await controller.select(0)
    assert.equal(controller.state.result, null)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('late individual body loads cannot populate another identity or overwrite a new selection', async () => {
  const cache = history()
  const host = mockEditorHost({ text: source })
  let controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    await controller.run(1)
    controller.dispose()
    let entered!: () => void
    let finish!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    const get = cache.get
    cache.get = async (id, key) => {
      const result = await get(id, key)
      entered()
      await new Promise<void>((resolve) => { finish = resolve })
      return result
    }
    controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
    await host.orca.document!.get()
    await controller.settled()
    const selecting = controller.select(0)
    await started
    host.replace('GET https://different.test')
    await host.orca.document!.get()
    await controller.settled()
    finish()
    await selecting
    assert.equal(controller.state.stale, true)
    assert.equal(controller.state.historyBusy, false)
    assert.equal(controller.state.responses.filter(Boolean).length, 0)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('cancelling a rerun keeps every previously completed card available for selection', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: typeof answer) => void
  let pending = false
  const controller = createController(host.orca.document!, async () => pending
    ? new Promise((resolve) => { finish = resolve }) : answer, () => {}, undefined, history())
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    const preview = controller.state.requestPreview
    await controller.run(1)
    pending = true
    const rerun = controller.run(0)
    controller.cancel()
    finish(answer)
    await rerun
    await controller.select(0)
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.requestPreview, preview)
    await controller.select(1)
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.responses.filter(Boolean).length, 2)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('a temporary restore/save failure can recover without trapping subsequent saves on invalid local identities', async () => {
  const cache = history()
  const read = cache.read
  const save = cache.save
  cache.read = async () => { throw new Error('unavailable') }
  cache.save = async () => { throw new Error('unavailable') }
  const host = mockEditorHost({ text: 'GET https://example.test/one' })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    assert.ok(controller.state.historyMessage)
    await controller.select(0)
    assert.deepEqual(controller.state.result, answer)
    cache.read = read
    cache.save = save
    await controller.run()
    assert.equal(controller.state.historyMessage, '')
    assert.equal((await cache.read(null)).entries.length, 1)
  } finally {
    controller.dispose()
    host.dispose()
  }
})
