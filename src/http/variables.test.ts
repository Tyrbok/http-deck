import { assert, test } from 'orca/testing'
import { parseRequests } from './requests'
import { resolveRequest, resolveRequestWithVariables, variableResolver } from './variables'

test('file variables resolve forward and recursive references without creating a preamble card', () => {
  const source = '# Notes\r\n@url = https://{{domain}}\r\n@domain = example.test\r\n@id = 7\r\n\r\n### Item\r\nGET {{url}}/{{id}}\r\n'
  const blocks = parseRequests(source, { domain: 'other.test' })
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].line, 7)
  assert.equal(blocks[0].request?.url, 'https://example.test/7')
  assert.ok(blocks[0].source.includes('{{url}}'))
  assert.ok(blocks[0].preparedSource?.includes('https://example.test/7\r\n'))
  assert.deepEqual(parseRequests('@name = unused\n# No requests\n'), [])
})

test('substitution preserves body whitespace and CRLF and accepts multiline values only in bodies', () => {
  const source = 'POST https://example.test\r\nX-Token: {{token}}\r\n\r\n  {{body}}\r\n'
  const [block] = parseRequests(source, { token: 'fake', body: 'first\nsecond' })
  assert.deepEqual(block.request?.headers, [['X-Token', 'fake']])
  assert.equal(block.request?.body, '  first\nsecond\r\n')
  for (const injected of ['one\nX-Injected: two', 'one\r\nX-Injected: two', 'one\r', '\r']) {
    const [invalid] = parseRequests('GET https://example.test\nX-Token: {{token}}', { token: injected })
    assert.equal(invalid.request, undefined)
    assert.ok(invalid.error?.includes('line breaks'))
    assert.equal(invalid.error?.includes(injected), false)
    assert.throws(() => resolveRequest('GET https://{{domain}}', { domain: injected }), /line breaks/)
  }
})

test('request captures map each expanded occurrence to its canonical field without value matching', () => {
  const source = [
    '# {{commentOnly}} is not part of the request',
    '@inner = Ada Smith',
    '@outer = {{inner}}',
    '@token = shared-value',
    '@alias = shared-value',
    '### Mapped request',
    'POST https://example.test/items?q={{outer}}&again={{outer}}',
    'X-Token: {{token}}',
    'X-Alias: {{alias}}',
    '',
    '{"name":"{{outer}}","literal":"shared-value"}',
    '> {% client.log("handler-only"); %}'
  ].join('\n')
  const [block] = parseRequests(source)
  assert.equal(block.error, undefined)
  assert.equal(block.request?.url, 'https://example.test/items?q=Ada%20Smith&again=Ada%20Smith')
  const text = [
    `POST ${block.request!.url}`,
    'X-Token: shared-value',
    'X-Alias: shared-value',
    '',
    '{"name":"Ada Smith","literal":"shared-value"}\n'
  ].join('\n')
  assert.equal(block.request?.body, '{"name":"Ada Smith","literal":"shared-value"}\n')
  assert.equal(block.preparedSource?.includes('handler-only'), false)
  assert.equal(block.requestVariables?.map(({ name }) => name).join(','), 'outer,outer,token,alias,outer')
  assert.deepEqual(block.requestVariables?.map(({ name, start, length }) => ({
    name, value: text.slice(start, start + length)
  })), [
    { name: 'outer', value: 'Ada%20Smith' },
    { name: 'outer', value: 'Ada%20Smith' },
    { name: 'token', value: 'shared-value' },
    { name: 'alias', value: 'shared-value' },
    { name: 'outer', value: 'Ada Smith' }
  ])
  assert.equal(block.requestVariables?.length, 5)
})

test('empty references retain a zero-width occurrence and unrepresentable parser changes fail closed', () => {
  const [empty] = parseRequests('GET https://example.test/{{empty}}\nX-Empty: {{empty}}', { empty: '' })
  assert.equal(empty.request?.url, 'https://example.test/')
  assert.equal(empty.requestVariables?.length, 2)
  assert.equal(empty.requestVariables?.every(({ length }) => length === 0), true)
  const [version] = parseRequests('GET https://example.test HTTP/{{version}}', { version: '1.1' })
  assert.equal(version.request?.url, 'https://example.test')
  assert.equal(version.requestVariables, undefined)
})

test('method and header-name references retain their exact canonical ranges', () => {
  const [block] = parseRequests([
    '@method = POST',
    '@target = https://example.test/items',
    '@header = X-Token',
    '@value = fake',
    '### Dynamic fields',
    '{{method}} {{target}}',
    '{{header}}: {{value}}'
  ].join('\n'))
  assert.equal(block.error, undefined)
  const text = 'POST https://example.test/items\nX-Token: fake'
  assert.deepEqual(block.requestVariables?.map(({ name, start, length }) => ({
    name, value: text.slice(start, start + length)
  })), [
    { name: 'method', value: 'POST' },
    { name: 'target', value: 'https://example.test/items' },
    { name: 'header', value: 'X-Token' },
    { name: 'value', value: 'fake' }
  ])
})

test('an oversized occurrence map is omitted without invalidating the resolved request', () => {
  const body = '{{x}}'.repeat(4096)
  const [block] = parseRequests(`POST https://example.test/items\n\n${body}`, { x: 'y' })
  assert.equal(block.error, undefined)
  assert.equal(block.request?.body, 'y'.repeat(4096))
  assert.equal(block.requestVariables, undefined)
})

test('missing, cyclic, malformed and excessively deep references fail without exposing variable values', () => {
  assert.throws(() => variableResolver({})('{{missing}}'), /Unresolved variable/)
  assert.throws(() => variableResolver({ a: '{{b}}', b: '{{a}}' })('{{a}}'), /Cyclic/)
  assert.throws(() => variableResolver({ a: '{{a}}' })('{{a}}'), /Cyclic/)
  assert.throws(() => variableResolver({})('{{$timestamp}}'), /Unsupported/)
  assert.throws(() => variableResolver({ secret: 'SECRET{{missing}}' })('{{secret}}'), (error: Error) => !error.message.includes('SECRET'))
  const deep: Record<string, string> = {}
  for (let index = 0; index < 34; index++) deep[`v${index}`] = `{{v${index + 1}}}`
  assert.throws(() => variableResolver(deep)('{{v0}}'), /deeply/)
})

test('expansion and the resolved serialized request are bounded before transport', () => {
  assert.throws(() => variableResolver({ a: 'x'.repeat(30 * 1024) })('{{a}}{{a}}'), /limit/)
  const [block] = parseRequests('POST https://example.test\n\n{{large}}', { large: '\u0001'.repeat(10 * 1024) })
  assert.equal(block.request, undefined)
  assert.ok(block.error?.includes('48 KiB'))
  assert.throws(() => variableResolver({ a: '' })('{{a}}'.repeat(4097)), /Too many/)
})

test('invalid or duplicate preamble declarations fail all requests, and later declarations are not evaluated', () => {
  for (const declaration of ['@bad declaration', '@id = 1\n@id = 2']) {
    const blocks = parseRequests(`${declaration}\n### One\nGET https://example.test\n### Two\nGET https://example.test/two`)
    assert.equal(blocks.length, 2)
    assert.ok(blocks.every((block) => !block.request && block.error?.includes('declaration')))
  }
  const [late] = parseRequests('### Request\n@domain = example.test\nGET https://{{domain}}')
  assert.equal(late.request, undefined)
})

test('resolved variables cannot bypass protocol, embedded-credential, managed-header or script validation', () => {
  for (const source of [
    'GET {{target}}',
    'GET https://example.test\n{{header}}: value',
    'POST https://example.test\n\n{{script}}'
  ]) {
    const [block] = parseRequests(source, { target: 'file:///secret', header: 'Host', script: '> {% client.log("never") %}' })
    assert.equal(block.request, undefined)
  }
  assert.equal(parseRequests('GET {{target}}', { target: 'https://user:password@example.test' })[0].request, undefined)
})

test('prototype names are never inherited and may only resolve as explicitly declared data', () => {
  assert.throws(() => variableResolver({})('{{constructor}}'), /Unresolved/)
  const [block] = parseRequests('@__proto__ = example.test\nGET https://{{__proto__}}')
  assert.equal(block.request?.url, 'https://example.test')
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
})

test('pre-request expansion can retain only absent variables without expanding script content', () => {
  const source = 'GET https://{{domain}}/items/{{id}}\nX-Token: {{token}}'
  const expanded = resolveRequestWithVariables(source, {
    domain: 'fixture.test', token: 'PUBLIC_SECRET'
  }, { allowUnresolved: true })
  assert.equal(expanded.text, 'GET https://fixture.test/items/{{id}}\nX-Token: PUBLIC_SECRET')
  assert.throws(() => resolveRequest(source, { domain: 'fixture.test' }), /Unresolved variable/)
  assert.throws(() => resolveRequestWithVariables('GET https://{{$bad}}', {}, { allowUnresolved: true }), /Unsupported/)
})
