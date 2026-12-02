import { assert, test } from 'orca/testing'
import { requestTokens } from './request-highlight'

test('HTTP request lines, comments, headers and variables retain their source text', () => {
  const source = '# Create a record\nPOST https://example.test/items/{{id}} HTTP/1.1\nX-Token: {{token}}\nContent-Type: application/json'
  const tokens = requestTokens(source)
  assert.equal(tokens.map(({ text }) => text).join(''), source)
  assert.equal(tokens.some(({ kind, text }) => kind === 'method' && text === 'POST'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'url' && text === 'https://example.test/items/'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'variable' && text === '{{id}}'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'version' && text === 'HTTP/1.1'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'comment' && text === '# Create a record'), true)
  assert.equal(tokens.filter(({ kind }) => kind === 'header').length, 2)
  assert.equal(tokens.filter(({ kind }) => kind === 'header-separator').length, 2)
})

test('valid JSON request bodies highlight syntax without reformatting', () => {
  const source = 'PATCH https://example.test/items/1\nContent-Type: application/json\n\n{"name":"Orca","count":9007199254740993,"active":true,"empty":null}'
  const tokens = requestTokens(source)
  assert.equal(tokens.map(({ text }) => text).join(''), source)
  for (const [kind, text] of [
    ['json-key', '"name"'], ['json-string', '"Orca"'], ['json-number', '9007199254740993'],
    ['json-boolean', 'true'], ['json-null', 'null'], ['json-punctuation', '{']
  ]) {
    assert.equal(tokens.some((token) => token.kind === kind && token.text === text), true)
  }
})

test('inline response handler delimiters and JavaScript are highlighted without changing the source', () => {
  const source = 'GET https://example.test\n> {%\nconst id = response.body.id;\nclient.global.set("id", String(id));\n%}'
  const tokens = requestTokens(source)
  assert.equal(tokens.map(({ text }) => text).join(''), source)
  assert.equal(tokens.filter(({ kind }) => kind === 'script-delimiter').length, 2)
  assert.equal(tokens.some(({ kind, text }) => kind === 'script-keyword' && text === 'const'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'script-property' && text === 'body'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'script-function' && text === 'String'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'script-string' && text === '"id"'), true)
})

test('single-line response handlers are highlighted and preserve nearby JSON request bodies', () => {
  const source = 'POST https://example.test/items\nContent-Type: application/json\n\n{"id":1}\n> {% client.global.set("id", response.body.id); %}'
  const tokens = requestTokens(source)
  assert.equal(tokens.map(({ text }) => text).join(''), source)
  assert.equal(tokens.some(({ kind, text }) => kind === 'json-key' && text === '"id"'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'json-number' && text === '1'), true)
  assert.equal(tokens.filter(({ kind }) => kind === 'script-delimiter').length, 2)
  assert.equal(tokens.some(({ kind, text }) => kind === 'script-function' && text === 'set'), false)
  assert.equal(tokens.some(({ kind, text }) => kind === 'script-property' && text === 'set'), true)
})

test('inline pre-request scripts are highlighted separately from the HTTP line and body', () => {
  const source = '# leading comment\n< {%\nrequest.variables.set("id", "42");\n%}\nGET https://example.test/items/{{id}}'
  const tokens = requestTokens(source)
  assert.equal(tokens.map(({ text }) => text).join(''), source)
  assert.equal(tokens.filter(({ kind }) => kind === 'script-delimiter').length, 2)
  assert.equal(tokens.some(({ kind, text }) => kind === 'method' && text === 'GET'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'script-property' && text === 'variables'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'variable' && text === '{{id}}'), true)
})

test('non-JSON bodies remain literal while template variables are highlighted', () => {
  const source = 'POST https://example.test/message\n\nhello {{name}}\n</span>'
  const tokens = requestTokens(source)
  assert.equal(tokens.map(({ text }) => text).join(''), source)
  assert.equal(tokens.some(({ kind, text }) => kind === 'variable' && text === '{{name}}'), true)
  assert.equal(tokens.some(({ kind, text }) => kind === 'plain' && text.includes('</span>')), true)
})

test('leading comments and requests without a body preserve all whitespace', () => {
  for (const source of ['# comment\n\nGET https://example.test', 'GET https://example.test\nAccept: application/json\n']) {
    assert.equal(requestTokens(source).map(({ text }) => text).join(''), source)
  }
})
