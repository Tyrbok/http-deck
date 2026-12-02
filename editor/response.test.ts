import { assert, test } from 'orca/testing'
import { responseTokens } from './response'

test('JSON responses distinguish keys, strings, numbers, booleans, null and punctuation', () => {
  const tokens = responseTokens('{"name":"Orca","count":-1.25e+3,"active":true,"other":false,"empty":null}')
  assert.deepEqual(tokens.filter(({ kind }) => kind === 'key').map(({ text }) => text),
    ['"name"', '"count"', '"active"', '"other"', '"empty"'])
  assert.deepEqual(tokens.filter(({ kind }) => kind === 'string'), [{ kind: 'string', text: '"Orca"' }])
  assert.deepEqual(tokens.filter(({ kind }) => kind === 'number'), [{ kind: 'number', text: '-1.25e+3' }])
  assert.deepEqual(tokens.filter(({ kind }) => kind === 'boolean'),
    [{ kind: 'boolean', text: 'true' }, { kind: 'boolean', text: 'false' }])
  assert.deepEqual(tokens.filter(({ kind }) => kind === 'null'), [{ kind: 'null', text: 'null' }])
  assert.equal(tokens[0].kind, 'punctuation')
})

test('pretty JSON preserves escaped strings, duplicate keys and large numbers', () => {
  const body = ' \r\n{\n\t"a\\\"b" : ["line\\nnext", "\\\\", "\\u00e9", 9007199254740993], "a\\\"b": -0\n}\r\n'
  const tokens = responseTokens(body)
  assert.equal(tokens.map(({ text }) => text).join(''),
    '{\n  "a\\\"b": [\n    "line\\nnext",\n    "\\\\",\n    "\\u00e9",\n    9007199254740993\n  ],\n  "a\\\"b": -0\n}')
  assert.equal(tokens.filter(({ kind }) => kind === 'key').length, 2)
  assert.equal(tokens.some(({ kind, text }) => kind === 'number' && text === '9007199254740993'), true)
})

test('arrays and top-level JSON scalar values are highlighted without relying on headers', () => {
  for (const [body, kind] of [
    ['"hello"', 'string'], ['42', 'number'], ['false', 'boolean'], ['null', 'null']
  ]) {
    assert.deepEqual(responseTokens(body), [{ kind, text: body }])
  }
  const body = '[{}, [], "a:b", 0, true, null]'
  assert.equal(responseTokens(body).map(({ text }) => text).join(''),
    '[\n  {},\n  [],\n  "a:b",\n  0,\n  true,\n  null\n]')
  assert.equal(responseTokens(body).some(({ kind, text }) => kind === 'string' && text === '"a:b"'), true)
})

test('top-level JSON scalars retain their received whitespace', () => {
  for (const body of [' \n "hello"\t', '\r\n42  ', ' false\n']) {
    assert.equal(responseTokens(body).map(({ text }) => text).join(''), body)
  }
})

test('plain text, HTML and malformed JSON remain unchanged and unhighlighted', () => {
  for (const body of ['hello', '<script>alert(1)</script>', '{"key":', '{"key":true,}', ' ', '{"bad":"\\x"}']) {
    assert.deepEqual(responseTokens(body), [{ kind: 'plain', text: body }])
  }
})

test('HTML-like content inside valid JSON remains literal token text', () => {
  const text = '"</span><img src=x onerror=alert(1)>&"'
  const body = `{"html":${text}}`
  assert.deepEqual(responseTokens(body).filter(({ kind }) => kind === 'string'), [{ kind: 'string', text }])
  assert.equal(responseTokens(body).map(({ text }) => text).join(''),
    `{\n  "html": ${text}\n}`)
})

test('truncation notices stay plain for both valid JSON and incomplete previews', () => {
  const suffix = '\n\n[Preview truncated at 96 KiB]'
  assert.deepEqual(responseTokens('{"key":', true), [{ kind: 'plain', text: '{"key":' + suffix }])
  const tokens = responseTokens('{"key":1}', true)
  assert.equal(tokens.some(({ kind }) => kind === 'key'), true)
  assert.deepEqual(tokens[tokens.length - 1], { kind: 'plain', text: suffix })
  assert.equal(tokens.map(({ text }) => text).join(''), '{\n  "key": 1\n}' + suffix)
})

test('empty responses retain their placeholder and optional truncation notice', () => {
  assert.deepEqual(responseTokens(''), [{ kind: 'plain', text: '(Empty response body)' }])
  assert.deepEqual(responseTokens('', true),
    [{ kind: 'plain', text: '(Empty response body)\n\n[Preview truncated at 96 KiB]' }])
})
