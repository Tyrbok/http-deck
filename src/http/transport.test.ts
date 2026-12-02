import { assert, test } from 'orca/testing'
import { withServer } from '../../tests/server'
import { executeRequest, MAX_RESPONSE_BYTES } from './transport'

test('sends a GET and returns status, headers, body and duration', async () => {
  await withServer((request, response) => {
    assert.equal(request.method, 'GET')
    assert.equal(request.headers['x-test'], 'present')
    response.setHeader('Content-Type', 'application/json')
    response.end('{"message":"hello"}')
  }, async (url) => {
    const result = await executeRequest(`GET ${url}/post\nX-Test: present`)
    assert.ok(result.ok)
    assert.equal(result.status, 200)
    assert.equal(result.body, '{"message":"hello"}')
    assert.equal(result.truncated, false)
    assert.ok(result.durationMs >= 0)
    assert.ok(result.headers.some(([key, value]) => key === 'content-type' && value === 'application/json'))
  })
})

test('sends text bodies without trimming or changing line endings', async () => {
  await withServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk.toString()
    assert.equal(request.method, 'POST')
    assert.equal(body, '  body\r\n')
    response.end('accepted')
  }, async (url) => {
    const result = await executeRequest(`POST ${url}\r\nContent-Type: text/plain\r\n\r\n  body\r\n`)
    assert.ok(result.ok)
    assert.equal(result.body, 'accepted')
  })
})

test('sends encoded URL spaces exactly once without changing headers or bodies', async () => {
  await withServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk.toString()
    assert.equal(request.url, '/a%20path?message=Hello%20from%20HTTP%20Deck&tag=already%20encoded&tag=two%20words')
    assert.equal(request.headers['x-message'], 'Hello from HTTP Deck')
    assert.equal(body, 'Hello from HTTP Deck')
    response.end('accepted')
  }, async (url) => {
    const result = await executeRequest(
      `POST ${url}/a path?message=Hello from HTTP Deck&tag=already%20encoded&tag=two words\nX-Message: Hello from HTTP Deck\n\nHello from HTTP Deck`
    )
    assert.ok(result.ok)
    assert.equal(result.body, 'accepted')
  })
})

test('returns HTTP errors as responses rather than connection failures', async () => {
  await withServer((_request, response) => {
    response.writeHead(404)
    response.end('not found')
  }, async (url) => {
    const result = await executeRequest(`GET ${url}`)
    assert.ok(result.ok)
    assert.equal(result.status, 404)
    assert.equal(result.body, 'not found')
  })
})

test('does not follow redirects or forward credentials to another URL', async () => {
  let calls = 0
  await withServer((_request, response) => {
    calls++
    response.writeHead(302, { Location: '/target' })
    response.end()
  }, async (url) => {
    const result = await executeRequest(`GET ${url}\nAuthorization: Bearer local-test-only`)
    assert.ok(result.ok)
    assert.equal(result.status, 302)
    assert.equal(calls, 1)
  })
})

test('bounds response previews and stays below the bridge result limit after JSON escaping', async () => {
  await withServer((_request, response) => {
    response.end('\x01'.repeat(MAX_RESPONSE_BYTES + 1024))
  }, async (url) => {
    const result = await executeRequest(`GET ${url}`)
    assert.ok(result.ok)
    assert.equal(result.truncated, true)
    assert.equal(result.body.length, MAX_RESPONSE_BYTES)
    assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength < 1024 * 1024)
  })
})

test('applies the timeout while waiting for the response body', async () => {
  await withServer((_request, response) => {
    response.writeHead(200)
    response.flushHeaders()
  }, async (url) => {
    const result = await executeRequest(`GET ${url}`, undefined, { timeoutMs: 40 })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.code, 'timeout')
  })
})

test('cancels an in-flight request without waiting for its timeout', async () => {
  let received!: () => void
  const arrived = new Promise<void>((resolve) => { received = resolve })
  await withServer((_request, response) => {
    response.writeHead(200)
    response.flushHeaders()
    received()
  }, async (url) => {
    const controller = new AbortController()
    const pending = executeRequest(`GET ${url}`, controller.signal)
    await arrived
    controller.abort()
    const result = await pending
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.code, 'cancelled')
  })
})

test('does not send invalid or already-cancelled requests', async () => {
  let calls = 0
  const fetcher = (async () => { calls++; throw new Error('must not run') }) as typeof fetch
  const cancelled = new AbortController()
  cancelled.abort()
  const invalid = await executeRequest('GET file:///secret', undefined, { fetch: fetcher })
  const aborted = await executeRequest('GET https://example.com', cancelled.signal, { fetch: fetcher })
  assert.equal(invalid.ok, false)
  assert.equal(aborted.ok, false)
  if (!invalid.ok) assert.equal(invalid.code, 'invalid_request')
  if (!aborted.ok) assert.equal(aborted.code, 'cancelled')
  assert.equal(calls, 0)
})

test('does not expose sensitive transport error messages', async () => {
  const fetcher = (async () => { throw new Error('secret-token and private URL') }) as typeof fetch
  const result = await executeRequest('GET https://example.com', undefined, { fetch: fetcher })
  assert.equal(result.ok, false)
  assert.ok(!JSON.stringify(result).includes('secret-token'))
})

test('refuses response headers that exceed the bridge budget', async () => {
  const fetcher = (async () =>
    new Response(null, { headers: { 'X-Large': 'x'.repeat(25 * 1024) } })) as typeof fetch
  const result = await executeRequest('GET https://example.com', undefined, { fetch: fetcher })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.message, 'Response headers exceed the 24 KiB limit.')
})
