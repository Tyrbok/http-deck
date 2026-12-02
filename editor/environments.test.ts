import { assert, mockEditorHost, test } from 'orca/testing'
import { createController } from './controller'
import { parseRequest } from '../src/http/requests'
import { executeRequest, type HttpResult } from '../src/http/transport'
import type { EnvironmentFile } from '../src/http/environments'
import { createResponseStore } from '../src/responses'
import { memoryStorage } from '../tests/response-fixture'
import type { ResponseHistory } from './history'
import { withServer } from '../tests/server'

const source = '# Environment fixture\n@id = 1\n### Echo\nGET https://{{domain}}/get?message={{message}}&id={{id}}\nX-Token: {{token}}'
const answer: HttpResult = { ok: true, status: 200, statusText: 'OK', durationMs: 1, headers: [], body: 'accepted', truncated: false }
const file = (name: string, value: unknown): EnvironmentFile => ({ name, size: 0, text: async () => JSON.stringify(value) })
const publicFile = () => file('http-client.env.json', {
  demo: { domain: 'example.test', message: 'hello', id: 99, token: 'public' },
  other: { domain: 'other.test', message: 'bye', token: 'other' }
})
const privateFile = () => file('http-client.private.env.json', { demo: { token: 'FAKE_PRIVATE_TOKEN' } })

test('import and environment selection never run or edit; Run sends resolved values with file/private/public precedence', async () => {
  const host = mockEditorHost({ text: source })
  const calls: string[] = []
  const controller = createController(host.orca.document!, async (text) => { calls.push(text); return answer }, () => {})
  try {
    await host.orca.document!.get()
    assert.equal(controller.state.requests.length, 1)
    await controller.loadEnvironments([publicFile(), privateFile()])
    assert.deepEqual(controller.state.environments, ['demo', 'other'])
    assert.equal(controller.state.environment, '')
    controller.setEnvironment('missing')
    assert.equal(controller.state.environment, '')
    controller.setEnvironment('demo')
    assert.deepEqual(calls, [])
    assert.equal(controller.state.requests[0].error, undefined)
    assert.ok(controller.state.requests[0].source.includes('{{token}}'))
    assert.equal(controller.state.requests[0].source.includes('FAKE_PRIVATE_TOKEN'), false)
    await controller.run()
    assert.equal(calls.length, 1)
    const request = parseRequest(calls[0])
    assert.equal(request.url, 'https://example.test/get?message=hello&id=1')
    assert.deepEqual(request.headers, [['X-Token', 'FAKE_PRIVATE_TOKEN']])
    assert.equal(host.text, source)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('reloading replaces both configs, cancellation changes nothing, and failed imports cannot reuse old secrets', async () => {
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {})
  try {
    await host.orca.document!.get()
    await controller.loadEnvironments([publicFile(), privateFile()])
    controller.setEnvironment('demo')
    await controller.loadEnvironments([])
    assert.equal(controller.state.environment, 'demo')
    await controller.loadEnvironments([publicFile()])
    controller.setEnvironment('demo')
    assert.deepEqual(controller.state.requests[0].request?.headers, [['X-Token', 'public']])
    await controller.loadEnvironments([file('http-client.env.json', { demo: { token: { sensitive: 'NEVER_SHOW' } } })])
    assert.deepEqual(controller.state.environments, [])
    assert.equal(controller.state.environment, '')
    assert.equal(controller.state.environmentStatus.includes('NEVER_SHOW'), false)
    await controller.run()
    assert.equal(calls, 0)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('changing environment cancels active work and ignores late results without sending a replacement', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  let calls = 0
  const controller = createController(host.orca.document!, (_text, currentSignal) => {
    calls++
    signal = currentSignal
    return new Promise((resolve) => { finish = resolve })
  }, () => {})
  try {
    await host.orca.document!.get()
    await controller.loadEnvironments([publicFile(), privateFile()])
    controller.setEnvironment('demo')
    const pending = controller.run()
    controller.setEnvironment('other')
    assert.equal(signal.aborted, true)
    finish(answer)
    await pending
    assert.equal(controller.state.result, null)
    assert.equal(controller.state.environment, 'other')
    assert.equal(calls, 1)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('late file reads cannot restore unloaded files, replace newer imports, survive document changes or render after closing', async () => {
  for (const action of ['unload', 'reload', 'source', 'close']) {
    const host = mockEditorHost({ text: source })
    let finish!: (text: string) => void
    let renders = 0
    const controller = createController(host.orca.document!, async () => answer, () => { renders++ })
    try {
      await host.orca.document!.get()
      const pending = controller.loadEnvironments([{
        name: 'http-client.env.json', size: 0,
        text: () => new Promise((resolve) => { finish = resolve })
      }])
      if (action === 'unload') controller.unloadEnvironments()
      if (action === 'reload') await controller.loadEnvironments([publicFile()])
      if (action === 'source') {
        host.replace(source + '\n# Changed Source')
        await host.orca.document!.get()
      }
      if (action === 'close') controller.dispose()
      const before = renders
      finish('{"late":{"domain":"late.test"}}')
      await pending
      assert.equal(renders, before)
      assert.equal(controller.state.environments.includes('late'), false)
      assert.equal(controller.state.environmentBusy, action === 'close')
    } finally {
      controller.dispose()
      host.dispose()
    }
  }
})

test('file-only variables require no imported files, while read-only documents still cannot execute', async () => {
  for (const readOnly of [false, true]) {
    const text = '@domain = example.test\nGET https://{{domain}}'
    const host = mockEditorHost({ text }, { readOnly })
    let calls = 0
    const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {})
    try {
      await host.orca.document!.get()
      assert.equal(controller.state.requests.length, 1)
      assert.equal(controller.state.requests[0].request?.url, 'https://example.test')
      await controller.run()
      assert.equal(calls, readOnly ? 0 : 1)
      assert.deepEqual(host.edits, [])
    } finally {
      controller.dispose()
      host.dispose()
    }
  }
})

test('imported files belong only to their editor and Source edits do not invent another document identity', async () => {
  const host = mockEditorHost({ text: source })
  const first = createController(host.orca.document!, async () => answer, () => {})
  const second = createController(host.orca.document!, async () => answer, () => {})
  try {
    await host.orca.document!.get()
    await first.loadEnvironments([publicFile(), privateFile()])
    first.setEnvironment('demo')
    assert.equal(first.state.requests[0].error, undefined)
    assert.deepEqual(second.state.environments, [])
    assert.equal(second.state.requests[0].request, undefined)
    host.replace(source + '\n')
    await host.orca.document!.get()
    assert.deepEqual(first.state.environments, ['demo', 'other'])
    assert.equal(first.state.environment, 'demo')
    assert.ok(first.state.requests[0].request)
    assert.deepEqual(host.edits, [])
  } finally {
    first.dispose()
    second.dispose()
    host.dispose()
  }
})

test('response hashes track resolved variables, but imported credentials are never persisted', async () => {
  const storage = memoryStorage()
  const store = createResponseStore(storage)
  const cache: ResponseHistory = {
    read: (id) => store.read('editor', id),
    save: (id, input) => store.save('editor', id, input),
    clear: (id) => store.clear('editor', id),
    matches: async (text, hash) => store.matches(text, hash),
    get: (id, key) => store.get('editor', id, key),
    identify: async (sources) => store.identify(sources)
  }
  const host = mockEditorHost({ text: source })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.loadEnvironments([publicFile(), privateFile()])
    controller.setEnvironment('demo')
    await controller.settled()
    await controller.run()
    controller.setEnvironment('other')
    await controller.settled()
    assert.equal(controller.state.stale, true)
    assert.deepEqual(controller.state.result, answer)
    controller.setEnvironment('demo')
    await controller.settled()
    assert.equal(controller.state.stale, false)
    assert.equal(JSON.stringify([...storage.values.values()]).includes('FAKE_PRIVATE_TOKEN'), false)
    assert.equal(JSON.stringify([...storage.values.values()]).includes('example.test'), false)
    controller.unloadEnvironments()
    await controller.settled()
    assert.equal(controller.state.stale, true)
    assert.equal(controller.state.requests[0].request, undefined)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('resolved environment requests reach only the local echo fixture after an explicit Run', async () => {
  let calls = 0
  await withServer((request, response) => {
    calls++
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ url: request.url, token: request.headers['x-token'] }))
  }, async (url) => {
    const host = mockEditorHost({ text: 'GET {{url}}/get?message={{message}}\nX-Token: {{token}}' })
    const controller = createController(host.orca.document!, executeRequest, () => {})
    try {
      await host.orca.document!.get()
      await controller.loadEnvironments([
        file('http-client.env.json', { demo: { url, message: 'hello' } }),
        privateFile()
      ])
      controller.setEnvironment('demo')
      assert.equal(calls, 0)
      await controller.run()
      assert.equal(calls, 1)
      assert.ok(controller.state.result?.ok)
      assert.deepEqual(JSON.parse(controller.state.result.body), { url: '/get?message=hello', token: 'FAKE_PRIVATE_TOKEN' })
      assert.deepEqual(host.edits, [])
    } finally {
      controller.dispose()
      host.dispose()
    }
  })
})

test('a pending environment import cannot overlap Clear storage mutations', async () => {
  const host = mockEditorHost({ text: source })
  let mutations = 0
  let finish!: (text: string) => void
  const empty = { snapshot: null, entries: [] }
  const cache: ResponseHistory = {
    read: async () => empty,
    save: async () => empty,
    clear: async () => { mutations++; return empty },
    matches: async () => false,
    get: async () => null,
    identify: async (sources) => sources
  }
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    const loading = controller.loadEnvironments([{
      name: 'http-client.env.json', size: 0,
      text: () => new Promise((resolve) => { finish = resolve })
    }])
    await controller.settled()
    assert.equal(controller.state.historyReady, true)
    assert.equal(controller.state.environmentBusy, true)
    await controller.clearResponse()
    assert.equal(mutations, 0)
    finish('{"demo":{"domain":"example.test"}}')
    await loading
    await controller.settled()
    assert.equal(controller.state.historyBusy, false)
    assert.equal(controller.state.environmentBusy, false)
  } finally {
    controller.dispose()
    host.dispose()
  }
})
