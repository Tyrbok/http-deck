import { assert, test } from 'orca/testing'
import { hasNoLogDirective, MAX_REQUEST_BYTES, parseRequest, parseRequests, requestFits } from './requests'
import { environmentVariables, readEnvironmentFiles } from './environments'

// Test-owned data: editing the demo files must never break installation or read real secrets.
const variableFixture = [
  '@postId = 1',
  '### Get a single post',
  'GET https://{{domain}}/posts/{{postId}}',
  'Accept: application/json',
  '',
  '### Get comments for that post',
  'GET https://{{domain}}/posts/{{postId}}/comments',
  'Accept: application/json',
  '',
  '### Echo a message and a fictional private token',
  'GET https://{{echoDomain}}/get?message={{message}}',
  'Accept: application/json',
  'X-Demo-Token: {{apiToken}}'
].join('\n')

test('@no-log is a per-request leading comment with hash/slash syntax, whitespace and CRLF support', () => {
  for (const directive of ['# @no-log', '// @no-log', ' \t#\t@no-log \t']) {
    const text = `### Private\r\n${directive}\r\nGET https://example.test/private\r\n### Public\r\nGET https://example.test/public`
    const blocks = parseRequests(text)
    assert.equal(blocks.length, 2)
    assert.equal(blocks[0].noLog, true)
    assert.equal(blocks[1].noLog, undefined)
    assert.ok(blocks.every((block) => block.request && !block.error))
    assert.equal(hasNoLogDirective(blocks[0].source), true)
    assert.equal(text.includes(directive), true)
  }
})

test('@no-log text in a body, header, ignored handler or another directive is not a persistence instruction', () => {
  for (const source of [
    'POST https://example.test\n\n# @no-log',
    'POST https://example.test\n\n// @no-log',
    'GET https://example.test\n# @no-log',
    'GET https://example.test\nX-Text: @no-log',
    '# @no-log-extra\nGET https://example.test',
    '# @no-log true\nGET https://example.test',
    'GET https://example.test\n> {%\n# @no-log\n%}'
  ]) {
    assert.equal(hasNoLogDirective(source), false)
    assert.equal(parseRequests(source)[0].noLog, undefined)
  }
})

test('finds named literal requests without executing them', () => {
  const text = [
    '# Literal parser fixture, independent of the evolving variable example.',
    '',
    '### Get a single post',
    'GET https://example.test/posts/1',
    'Accept: application/json',
    '',
    '### Get comments for that post',
    'GET https://example.test/posts/1/comments',
    'Accept: application/json'
  ].join('\n')
  const blocks = parseRequests(text)
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].title, 'Get a single post')
  assert.equal(blocks[0].request?.url, 'https://example.test/posts/1')
  assert.equal(blocks[1].title, 'Get comments for that post')
  assert.equal(blocks[1].request?.url, 'https://example.test/posts/1/comments')
  assert.equal(blocks[1].request?.method, 'GET')
  assert.deepEqual(blocks[0].request?.headers, [['Accept', 'application/json']])
  assert.ok(blocks.every((block) => !block.error))
})

test('a variable fixture has three request cards and requires an environment without executing it', () => {
  const blocks = parseRequests(variableFixture)
  const requests = blocks.filter((block) => /^GET /m.test(block.source))
  assert.deepEqual(requests.map((block) => block.title), [
    'Get a single post',
    'Get comments for that post',
    'Echo a message and a fictional private token'
  ])
  assert.equal(blocks.length, 3)
  assert.ok(blocks.every((block) => !block.request && block.error?.includes('Unresolved variable')))
})

test('variables resolve with isolated public and private fixtures without reading demo files or using the network', async () => {
  const publicConfig = { demo: { domain: 'example.test', echoDomain: 'echo.example.test', message: 'hello-from-tests' } }
  const privateTemplate = { demo: { apiToken: 'FAKE_DEMO_TOKEN_DO_NOT_USE' } }
  assert.deepEqual(Object.keys(publicConfig), ['demo'])
  assert.deepEqual(Object.keys(privateTemplate), ['demo'])
  const definitions = new Set([
    ...Object.keys(publicConfig.demo),
    ...Object.keys(privateTemplate.demo),
    ...Array.from(variableFixture.matchAll(/^@(\w+)\s*=/gm), (match) => match[1])
  ])
  const references = Array.from(variableFixture.matchAll(/\{\{(\w+)\}\}/g), (match) => match[1])
  assert.ok(references.length > 0)
  assert.ok(references.every((name) => definitions.has(name)))
  assert.equal(privateTemplate.demo.apiToken, 'FAKE_DEMO_TOKEN_DO_NOT_USE')
  const collection = await readEnvironmentFiles([
    { name: 'http-client.env.json', size: 0, text: async () => JSON.stringify(publicConfig) },
    { name: 'http-client.private.env.json', size: 0, text: async () => JSON.stringify(privateTemplate) }
  ])
  const blocks = parseRequests(variableFixture, environmentVariables(collection, 'demo'))
  assert.equal(blocks.length, 3)
  assert.ok(blocks.every((block) => block.request && !block.error))
  assert.equal(blocks[0].request?.url, 'https://example.test/posts/1')
  assert.equal(blocks[1].request?.url, 'https://example.test/posts/1/comments')
  assert.equal(blocks[2].request?.url, 'https://echo.example.test/get?message=hello-from-tests')
  assert.deepEqual(blocks[2].request?.headers, [['Accept', 'application/json'], ['X-Demo-Token', 'FAKE_DEMO_TOKEN_DO_NOT_USE']])
  assert.ok(blocks[2].source.includes('{{apiToken}}'))
  assert.equal(blocks[2].source.includes('FAKE_DEMO_TOKEN'), false)
})

test('automatically encodes spaces in a resolved URL without requiring quoted or encoded variables', () => {
  const source = [
    '@domain = example.test',
    '@message = Hello from HTTP Deck',
    '@itemId = 1',
    '### Echo query parameters',
    'GET https://{{domain}}/get?message={{message}}&itemId={{itemId}}',
    'Accept: application/json'
  ].join('\n')
  const [resolved] = parseRequests(source)
  assert.equal(resolved.request?.url, 'https://example.test/get?message=Hello%20from%20HTTP%20Deck&itemId=1')
  assert.equal(resolved.error, undefined)
  assert.ok(resolved.source.includes('{{message}}'))
  const [encoded] = parseRequests(source.replace('@message = Hello from HTTP Deck', '@message = Hello%20from%20HTTP%20Deck'))
  assert.equal(encoded.request?.url, resolved.request?.url)
  assert.equal(encoded.error, undefined)
})

test('encodes URL spaces in paths and repeated query parameters without changing headers, bodies or percent escapes', () => {
  for (const ending of ['\n', '\r\n']) {
    const source = [
      '@message = Hello from HTTP Deck',
      'POST https://example.test/a path?message={{message}}&tag=one%20two&tag=three four HTTP/1.1',
      'X-Message: {{message}}',
      '',
      '{{message}}'
    ].join(ending)
    const [block] = parseRequests(source)
    assert.equal(block.error, undefined)
    assert.equal(block.request?.url, 'https://example.test/a%20path?message=Hello%20from%20HTTP%20Deck&tag=one%20two&tag=three%20four')
    assert.deepEqual(block.request?.headers, [['X-Message', 'Hello from HTTP Deck']])
    assert.equal(block.request?.body, 'Hello from HTTP Deck')
  }
})

test('URL space encoding still rejects invalid hosts, credentials, protocols and control characters', () => {
  for (const url of [
    'https://bad host.test/path',
    'https://user:secret@example.test/a path',
    'file:///a path',
    '/a path',
    'https://example.test/a\tpath',
    'https://example.test/a\x00path'
  ]) {
    assert.throws(() => parseRequest(`GET ${url}`))
  }
  const [lineBreak] = parseRequests('GET https://example.test/?message={{message}}', { message: 'hello\nworld' })
  assert.ok(lineBreak.error?.includes('cannot insert line breaks'))
})

test('enforces the serialized request limit after URL space encoding', () => {
  const source = `GET https://example.test/?message=${'a '.repeat(13 * 1024)}end`
  assert.equal(requestFits(source), true)
  assert.throws(() => parseRequest(source))
})

test('keeps request-line versions separate from URL spaces and diagnoses unsupported methods', () => {
  for (const version of ['', ' HTTP/1.0', ' HTTP/1.1']) {
    assert.equal(parseRequest(`GET https://example.test/a path${version}`).url, 'https://example.test/a%20path')
  }
  assert.ok(parseRequests('TRACE https://example.test/a path')[0].error?.includes('Unsupported HTTP method'))
  assert.ok(parseRequests('GET https://example.test/a path HTTP/2')[0].error?.includes('request-line versions'))
})

test('unsupported method diagnostics never echo a resolved variable', () => {
  const [block] = parseRequests('{{method}} https://example.test/', { method: 'FICTIONALMETHODSECRET' })
  assert.equal(block.error, 'Unsupported HTTP method.')
})

test('preserves body whitespace, CRLF line endings and repeated headers', () => {
  const request = parseRequest(
    'POST https://example.com/items HTTP/1.1\r\nX-Tag: first\r\nX-Tag: second\r\n\r\n  {"a": 1}\r\n'
  )
  assert.equal(request.body, '  {"a": 1}\r\n')
  assert.deepEqual(request.headers, [['X-Tag', 'first'], ['X-Tag', 'second']])
})

test('keeps invalid requests separate from valid ones', () => {
  const blocks = parseRequests(
    '# Only a preamble\n\n### Invalid\nGET {{baseUrl}}/posts\n\n### Valid\nGET https://example.com\n'
  )
  assert.equal(blocks.length, 2)
  assert.ok(blocks[0].error?.includes('Unresolved variable'))
  assert.equal(blocks[1].request?.url, 'https://example.com')
  assert.equal(blocks[1].line, 7)
})

test('supports a single unnamed request and ignores comment-only documents', () => {
  assert.equal(parseRequests('GET https://example.com')[0].title, 'Request 1')
  assert.deepEqual(parseRequests('# Notes\n// More notes\n\n### Empty\n'), [])
})

test('accepts leading comments and accented request titles with optional separator indentation', () => {
  for (const ending of ['\n', '\r\n']) {
    for (const indentation of ['', '  ', '\t']) {
      const source = [
        '# App configuration fixture',
        `${indentation}### Configuración remota que consulta la aplicación al arrancar`,
        'GET https://{{host}}/wp-content/uploads/data/v2/app.json',
        'Accept: application/json '
      ].join(ending)
      const blocks = parseRequests(source, { host: 'config.fixture.test' })
      assert.equal(blocks.length, 1)
      assert.equal(blocks[0].error, undefined)
      assert.equal(blocks[0].title, 'Configuración remota que consulta la aplicación al arrancar')
      assert.equal(blocks[0].request?.url, 'https://config.fixture.test/wp-content/uploads/data/v2/app.json')
      assert.equal(blocks[0].line, 3)
      assert.equal(blocks[0].preparedSource?.includes('###'), false)
    }
  }
})

test('indented separators split cards and do not allow file declarations after a separator', () => {
  for (const indentation of [' ', '\t']) {
    const source = [
      '# App configuration fixture',
      `${indentation}### First`,
      'GET https://example.test/first',
      `${indentation}### Second`,
      'GET https://example.test/second'
    ].join('\n')
    const blocks = parseRequests(source)
    assert.deepEqual(blocks.map((block) => [block.title, block.request?.url, block.line]), [
      ['First', 'https://example.test/first', 3],
      ['Second', 'https://example.test/second', 5]
    ])
    const invalid = parseRequests(`${indentation}### Invalid\n@host = example.test\nGET https://example.test`)
    assert.equal(invalid.length, 1)
    assert.equal(invalid[0].request, undefined)
    assert.ok(invalid[0].error?.includes('Declare file variables'))
  }
})

test('rejects external scripts, raw declarations, unresolved variables, file directives and unsupported methods', () => {
  for (const text of [
    '@host = https://example.com\nGET https://example.com',
    'GET https://example.com\n\n> ./handler.js',
    'POST https://example.com\n\n< ./secret.json',
    'TRACE https://example.com',
    'GET https://example.com\nX-Token: {{token}}'
  ]) {
    assert.throws(() => parseRequest(text))
  }
})

test('rejects unsafe URLs, malformed headers and transport-managed headers', () => {
  for (const text of [
    'GET file:///etc/passwd',
    'GET /posts/1',
    'GET https://user:secret@example.test',
    'GET https://example.com\nHost: other.example',
    'POST https://example.com\nContent-Length: 1',
    'GET https://example.com\nHeader without colon',
    'GET https://example.com\nHeader: bad\rvalue'
  ]) {
    assert.throws(() => parseRequest(text))
  }
})

test('rejects GET and HEAD bodies instead of silently discarding them', () => {
  assert.throws(() => parseRequest('GET https://example.com\n\nbody'))
  assert.throws(() => parseRequest('HEAD https://example.com\n\nbody'))
  assert.equal(parseRequest('GET https://example.com\nAccept: text/plain\n\n').body, undefined)
})

test('limits the serialized request envelope, including escaped characters', () => {
  assert.equal(requestFits('\x01'.repeat(MAX_REQUEST_BYTES / 2)), false)
  assert.throws(() => parseRequest(`POST https://example.com\n\n${'x'.repeat(MAX_REQUEST_BYTES)}`))
})

test('parses one leading inline request script without expanding its code or splitting on its contents', () => {
  const source = [
    '@host = fixture.test',
    '@fromFile = file-value',
    '### prepared request',
    '# a leading comment',
    '< {%',
    'const separator = "### not a second request";',
    'request.variables.set("id", "42");',
    '%}',
    'POST https://{{host}}/items/{{id}}',
    'X-File: {{fromFile}}',
    '',
    '{"id":"{{id}}"}',
    '> {% client.test("response", () => {}); %}'
  ].join('\n')
  const blocks = parseRequests(source)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].error, undefined)
  assert.equal(blocks[0].preRequest?.fileVariables.fromFile, 'file-value')
  assert.equal(blocks[0].request?.url, 'https://fixture.test/items/{{id}}')
  assert.deepEqual(blocks[0].request?.headers, [['X-File', 'file-value']])
  assert.equal(blocks[0].request?.body, '{"id":"{{id}}"}\n')
  assert.equal(blocks[0].responseHandler, ' client.test("response", () => {}); ')
  assert.equal(blocks[0].source, source.slice(source.indexOf('# a leading comment')))
  assert.equal(blocks[0].requestVariables, undefined)
})

test('rejects incomplete, duplicate, misplaced, and variable-introduced inline request scripts', () => {
  const malformed = [
    ['< {%\nrequest.variables.set("x", "y");\nGET https://fixture.test', 'Unclosed inline request script'],
    ['< {% %}\n< {% %}\nGET https://fixture.test', 'Only one inline request script'],
    ['GET https://fixture.test\n< {% %}', 'must appear before the HTTP request line']
  ] as const
  for (const [body, message] of malformed) {
    const [block] = parseRequests(body)
    assert.ok(block.error?.includes(message))
    assert.equal(block.request, undefined)
  }
  const [injected] = parseRequests('POST https://fixture.test\n\n{{payload}}', {
    payload: 'body\n< {% request.variables.set("x", "y"); %}'
  })
  assert.ok(injected.error?.includes('Variables cannot introduce inline scripts'))
  assert.equal(injected.request, undefined)
})

test('a pre-request script may fill path variables, but the request origin must resolve first', () => {
  const [allowed] = parseRequests([
    '< {% request.variables.set("item", "42"); %}',
    'GET https://fixture.test/items/{{item}}'
  ].join('\n'))
  assert.equal(allowed.error, undefined)
  assert.equal(allowed.request?.url, 'https://fixture.test/items/{{item}}')

  const [unresolvedOrigin] = parseRequests([
    '< {% request.variables.set("host", "fixture.test"); %}',
    'GET https://{{host}}/items'
  ].join('\n'))
  assert.ok(unresolvedOrigin.error)
  assert.equal(unresolvedOrigin.request, undefined)
})

test('the pre-request response fingerprint tracks selected environment values read only by the script', () => {
  const source = [
    '< {% request.variables.set("unused", request.environment.get("token")); %}',
    'GET https://fixture.test/items'
  ].join('\n')
  const [before] = parseRequests(source, {}, { token: 'before' })
  const [after] = parseRequests(source, {}, { token: 'after' })
  const [sameValuesOtherEnvironment] = parseRequests(source, {}, { token: 'before' }, 'staging')
  assert.equal(before.source, after.source)
  assert.notEqual(before.preRequest?.identitySource, after.preRequest?.identitySource)
  assert.notEqual(before.preRequest?.identitySource, sameValuesOtherEnvironment.preRequest?.identitySource)
})
