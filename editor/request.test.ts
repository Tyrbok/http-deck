import { assert, mockEditorHost, test } from 'orca/testing'
import { requestText } from './request'
import { parseRequest } from '../src/http/requests'
import { executeRequest, type HttpResult } from '../src/http/transport'
import { createController } from './controller'
import { createResponseStore } from '../src/responses'
import type { ResponseHistory } from './history'
import { memoryStorage } from '../tests/response-fixture'
import { withServer } from '../tests/server'

const answer: HttpResult = {
  ok: true, status: 200, statusText: 'OK', durationMs: 1,
  headers: [], body: 'response only', truncated: false
}
const source = '# Request preview fixture\n@id = 1\n### Echo\nGET https://{{domain}}/get?message={{message}}&id={{id}}\nX-Token: {{token}}'
const file = {
  name: 'http-client.env.json', size: 0,
  text: async () => JSON.stringify({
    demo: { domain: 'example.test', message: 'first', token: 'FAKE_FIRST_TOKEN' },
    other: { domain: 'other.test', message: 'second', token: 'FAKE_SECOND_TOKEN' }
  })
}
function history(store = createResponseStore(memoryStorage())): ResponseHistory {
  return {
    read: (id) => store.read('preview', id),
    save: (id, input) => store.save('preview', id, input),
    clear: (id) => store.clear('preview', id),
    matches: async (text, hash) => store.matches(text, hash),
    get: (id, key) => store.get('preview', id, key),
    identify: async (sources) => store.identify(sources)
  }
}

test('request text contains parsed method, URL and configured headers, not comments or automatic headers', () => {
  const request = parseRequest('# comment\nGET https://example.test/get?message=hello&id=1 HTTP/1.1\n# another comment\nAccept: application/json\nX-Repeat: first\nX-Repeat: second')
  assert.equal(requestText(request), 'GET https://example.test/get?message=hello&id=1\nAccept: application/json\nX-Repeat: first\nX-Repeat: second')
})

test('request text preserves literal bodies, whitespace, HTML-like data and explicit empty bodies', () => {
  for (const body of ['', ' \r\n{"html":"<img src=x onerror=alert(1)>","n":9007199254740993}\r\n ']) {
    const request = { method: 'POST', url: 'https://example.test/post', headers: [['Content-Type', 'application/json']] as [string, string][], body }
    assert.equal(requestText(request), `POST https://example.test/post\nContent-Type: application/json\n\n${body}`)
  }
})

test('the Run adapter receives only variable names and canonical ranges beside the unchanged request source', async () => {
  const host = mockEditorHost({ text: '@token = FICTIONAL_TOKEN\n### Request\nGET https://example.test?token={{token}}' })
  const calls: { source: string; variables?: unknown }[] = []
  const controller = createController(host.orca.document!, async (source, _signal, _scope, _environment, variables) => {
    calls.push({ source, variables })
    return answer
  }, () => {})
  try {
    await host.orca.document!.get()
    assert.equal(calls.length, 0)
    await controller.run()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].source, 'GET https://example.test?token=FICTIONAL_TOKEN')
    assert.deepEqual(calls[0].variables, controller.state.requestPreview?.variables)
    assert.equal(JSON.stringify(calls[0].variables).includes('FICTIONAL_TOKEN'), false)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('URL spaces are encoded in the Run capture without editing Source or sending on open or edit', async () => {
  const text = '@message = Hello from HTTP Deck\nGET https://example.test/get?message={{message}}\nX-Message: {{message}}'
  const host = mockEditorHost({ text })
  const calls: string[] = []
  const controller = createController(host.orca.document!, async (request) => { calls.push(request); return answer }, () => {})
  try {
    await host.orca.document!.get()
    assert.equal(controller.state.requests[0].error, undefined)
    assert.equal(controller.state.requestPreview, null)
    assert.deepEqual(calls, [])
    host.replace(text + '\nAccept: application/json')
    await host.orca.document!.get()
    assert.deepEqual(calls, [])
    await controller.run()
    assert.equal(calls.length, 1)
    const expected = 'GET https://example.test/get?message=Hello%20from%20HTTP%20Deck\nX-Message: Hello from HTTP Deck\nAccept: application/json'
    assert.equal(controller.state.requestPreview?.text, expected)
    assert.equal(requestText(parseRequest(calls[0])), expected)
    assert.equal(host.text, text + '\nAccept: application/json')
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Request captures resolved values only on Run and stays tied to the old response after switching environments', async () => {
  const host = mockEditorHost({ text: source })
  const calls: string[] = []
  const copies: string[] = []
  const controller = createController(host.orca.document!, async (text) => { calls.push(text); return answer }, () => {},
    async (text) => { copies.push(text) }, history())
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.loadEnvironments([file])
    controller.setEnvironment('demo')
    await controller.settled()
    assert.equal(controller.state.requestPreview, null)
    assert.deepEqual(calls, [])
    await controller.run()
    const preview = controller.state.requestPreview
    assert.deepEqual(preview, {
      environment: 'demo',
      text: 'GET https://example.test/get?message=first&id=1\nX-Token: FAKE_FIRST_TOKEN',
      variables: [
        { name: 'domain', start: 12, length: 12 },
        { name: 'message', start: 37, length: 5 },
        { name: 'id', start: 46, length: 1 },
        { name: 'token', start: 57, length: 16 }
      ]
    })
    assert.equal(preview?.text, requestText(parseRequest(calls[0])))
    controller.setEnvironment('other')
    await controller.settled()
    assert.equal(controller.state.requestPreview, preview)
    assert.equal(controller.state.stale, true)
    assert.equal(calls.length, 1)
    await controller.copy()
    assert.deepEqual(copies, ['response only'])
    await controller.run()
    assert.deepEqual(controller.state.requestPreview, {
      environment: 'other',
      text: 'GET https://other.test/get?message=second&id=1\nX-Token: FAKE_SECOND_TOKEN',
      variables: [
        { name: 'domain', start: 12, length: 10 },
        { name: 'message', start: 35, length: 6 },
        { name: 'id', start: 45, length: 1 },
        { name: 'token', start: 56, length: 17 }
      ]
    })
    assert.equal(controller.state.stale, false)
    assert.ok(controller.state.requests[0].source.includes('{{token}}'))
    assert.equal(host.text, source)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('resolved Request method, query, headers and body match the local HTTP fixture even for HTTP errors', async () => {
  let received: { method?: string; url?: string; token?: string | string[]; body: string } | undefined
  await withServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      received = { method: request.method, url: request.url, token: request.headers['x-token'], body }
      response.writeHead(422)
      response.end('fixture error')
    })
  }, async (url) => {
    const body = '{"message":"{{message}}","html":"<b>literal</b>"}\n'
    const host = mockEditorHost({ text: `@url = ${url}\n@message = hello\n@token = FAKE_LOCAL_TOKEN\nPOST {{url}}/post?message={{message}}\nX-Token: {{token}}\nContent-Type: application/json\n\n${body}` })
    const controller = createController(host.orca.document!, executeRequest, () => {})
    try {
      await host.orca.document!.get()
      assert.equal(received, undefined)
      assert.equal(controller.state.requestPreview, null)
      await controller.run()
      const preview = parseRequest(controller.state.requestPreview!.text)
      assert.deepEqual(received, {
        method: preview.method, url: new URL(preview.url).pathname + new URL(preview.url).search,
        token: 'FAKE_LOCAL_TOKEN', body: preview.body
      })
      assert.equal(preview.body, body.replace('{{message}}', 'hello'))
      assert.deepEqual(preview.headers, [['X-Token', 'FAKE_LOCAL_TOKEN'], ['Content-Type', 'application/json']])
      assert.equal(controller.state.requestPreview?.environment, 'No environment')
      assert.ok(controller.state.result?.ok)
      assert.equal(controller.state.result.status, 422)
      assert.deepEqual(host.edits, [])
    } finally {
      controller.dispose()
      host.dispose()
    }
  })
})

test('memory response caching never persists Request details or reconstructs them from new values', async () => {
  const storage = memoryStorage()
  const cache = history(createResponseStore(storage))
  const host = mockEditorHost({ text: source })
  const first = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await first.settled()
    await first.loadEnvironments([file])
    first.setEnvironment('demo')
    await first.settled()
    await first.run()
    assert.ok(first.state.requestPreview)
    const saved = JSON.stringify([...storage.values.values()])
    for (const sensitive of ['FAKE_FIRST_TOKEN', 'example.test', 'requestPreview', 'X-Token']) {
      assert.equal(saved.includes(sensitive), false)
    }
    first.dispose()
    for (const restoredCache of [cache, history(createResponseStore(storage))]) {
      const second = createController(host.orca.document!, async () => { throw new Error('Must not run') }, () => {}, undefined, restoredCache)
      try {
        await host.orca.document!.get()
        await second.settled()
        await second.loadEnvironments([file])
        second.setEnvironment('other')
        await second.settled()
        assert.deepEqual(second.state.result, restoredCache === cache ? answer : null)
        assert.equal(second.state.requestPreview, null)
      } finally {
        second.dispose()
      }
    }
  } finally {
    first.dispose()
    host.dispose()
  }
})

test('Source edits keep the old Request with its response; Clear removes it without document identity directives', async () => {
  const text = 'GET https://example.test/old'
  const host = mockEditorHost({ text })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, history())
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    const preview = controller.state.requestPreview
    host.replace(text.replace('/old', '/new'))
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.requestPreview, preview)
    assert.equal(controller.state.stale, true)
    await controller.clearResponse()
    assert.equal(controller.state.requestPreview, null)
    await controller.run()
    controller.dispose()
    host.replace('GET https://another.test')
    await host.orca.document!.get()
    await controller.settled()
    assert.equal(controller.state.requestPreview, null)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Cancel, changed documents and close discard Request details and ignore late completions', async () => {
  for (const action of ['cancel', 'source', 'close', 'environment']) {
    const host = mockEditorHost({ text: source })
    let finish!: (result: HttpResult) => void
    let signal!: AbortSignal
    const controller = createController(host.orca.document!, (_text, currentSignal) => {
      signal = currentSignal
      return new Promise((resolve) => { finish = resolve })
    }, () => {})
    try {
      await host.orca.document!.get()
      await controller.loadEnvironments([file])
      controller.setEnvironment('demo')
      const pending = controller.run()
      assert.equal(controller.state.requestPreview?.environment, 'demo')
      if (action === 'cancel') controller.cancel()
      if (action === 'source') {
        host.replace('GET https://example.test/changed')
        await host.orca.document!.get()
      }
      if (action === 'close') controller.dispose()
      if (action === 'environment') controller.setEnvironment('other')
      assert.equal(signal.aborted, true)
      assert.equal(controller.state.requestPreview, null)
      finish(answer)
      await pending
      assert.equal(controller.state.requestPreview, null)
    } finally {
      controller.dispose()
      host.dispose()
    }
  }
})

test('a failed worker call keeps the submitted Request inspectable and Clear removes it', async () => {
  const host = mockEditorHost({ text: 'GET https://example.test/get' })
  const controller = createController(host.orca.document!, async () => { throw new Error('private host error') }, () => {})
  try {
    await host.orca.document!.get()
    await controller.run()
    assert.equal(controller.state.requestPreview?.text, 'GET https://example.test/get')
    assert.equal(controller.state.result, null)
    assert.equal(controller.state.message.includes('private host error'), false)
    await controller.clearResponse()
    assert.equal(controller.state.requestPreview, null)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('restoring another cached response cannot attach the previous Request to it', async () => {
  const cache = history()
  const host = mockEditorHost({ text: 'GET https://example.test/first' })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    assert.ok(controller.state.requestPreview)
    await cache.save(null, { index: 0, title: 'Different', source: 'GET https://example.test/second', result: answer })
    host.replace('GET https://example.test/second')
    await host.orca.document!.get()
    await controller.settled()
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.requestPreview, null)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('failed Clear preserves the Request associated with the retained response', async () => {
  const cache = history()
  cache.clear = async () => { throw new Error('storage unavailable') }
  const host = mockEditorHost({ text: 'GET https://example.test/get' })
  const controller = createController(host.orca.document!, async () => answer, () => {}, undefined, cache)
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run()
    const preview = controller.state.requestPreview
    await controller.clearResponse()
    assert.equal(controller.state.requestPreview, preview)
    assert.deepEqual(controller.state.result, answer)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('browsing multiple responses keeps each submitted Request literal and does not rebuild it in another environment', async () => {
  const text = source + '\n### Second\nGET https://{{domain}}/other\nX-Token: {{token}}'
  const host = mockEditorHost({ text })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, undefined, history())
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.loadEnvironments([file])
    controller.setEnvironment('demo')
    await controller.settled()
    await controller.run(0)
    const first = controller.state.requestPreview
    await controller.run(1)
    const second = controller.state.requestPreview
    await controller.select(0)
    assert.equal(controller.state.requestPreview, first)
    controller.setEnvironment('other')
    await controller.settled()
    assert.equal(controller.state.requestPreview, first)
    assert.equal(controller.state.stale, true)
    await controller.select(1)
    assert.equal(controller.state.requestPreview, second)
    assert.equal(controller.state.requestPreview?.environment, 'demo')
    assert.equal(controller.state.stale, true)
    await controller.run(0)
    assert.equal(controller.state.requestPreview?.environment, 'other')
    await controller.select(1)
    assert.equal(controller.state.requestPreview, second)
    assert.equal(calls, 3)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})
