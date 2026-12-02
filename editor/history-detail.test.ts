import { assert, test } from 'orca/testing'
import type { HandlerOutput } from '../src/http/handler-contract'
import {
  historyBodyAvailable, historyBodyTokens, historyHandlerDetail, historyHandlerSummary,
  historyHeaderTokens, historyStatusTone, historyTestStatusLabel
} from './history-detail'

test('JSON response highlighting preserves types, escapes, whitespace and source text', () => {
  const body = '{\n  "escaped": "line\\nquote \\"value\\"",\n  "count": -1.25e2,\n  "active": true,\n  "disabled": false,\n  "empty": null\n}'
  const headers = [['Content-Type', 'application/json; charset=utf-8']] as [string, string][]
  const tokens = historyBodyTokens(body, headers, false)

  assert.ok(tokens)
  assert.equal(tokens.map(({ text }) => text).join(''), body)
  for (const [kind, text] of [
    ['json-key', '"escaped"'],
    ['json-string', '"line\\nquote \\"value\\""'],
    ['json-number', '-1.25e2'],
    ['json-boolean', 'true'],
    ['json-boolean', 'false'],
    ['json-null', 'null'],
    ['json-punctuation', ':']
  ]) {
    assert.equal(tokens.some((token) => token.kind === kind && token.text === text), true)
  }
})

test('JSON response highlighting accepts a case-insensitive +json media type with parameters', () => {
  const body = '{ "ok": true }'
  const tokens = historyBodyTokens(body, [['content-TYPE', 'application/problem+json; charset=UTF-8']], false)

  assert.ok(tokens)
  assert.equal(tokens.map(({ text }) => text).join(''), body)
  assert.equal(tokens.some(({ kind }) => kind === 'json-boolean'), true)
})

test('invalid, truncated, and non-JSON response bodies stay entirely literal', () => {
  const invalid = '{ "valid": true, }'
  const html = '<script>not executable</script>'
  assert.equal(historyBodyTokens(invalid, [['Content-Type', 'application/json']], false), null)
  assert.equal(historyBodyTokens('{"ok":true}', [['Content-Type', 'application/json']], true), null)
  assert.equal(historyBodyTokens(html, [['Content-Type', 'text/html']], false), null)
  assert.equal(historyBodyTokens(html, [], false), null)
})

test('empty response bodies are empty but whitespace-only bodies remain visible content', () => {
  assert.equal(historyBodyAvailable(''), false)
  assert.equal(historyBodyAvailable(' \n\t'), true)
})

test('response highlighting falls back to literal text above the colored-token budget', () => {
  const body = JSON.stringify(Array.from({ length: 2000 }, (_value, index) => index))
  assert.equal(historyBodyTokens(body, [['Content-Type', 'application/json']], false), null)
})

test('response header tokens preserve order, duplicates, and colons in values', () => {
  const headers: [string, string][] = [
    ['X-Repeat', 'first: value'],
    ['x-repeat', 'second:value']
  ]
  const tokens = historyHeaderTokens(headers)

  assert.equal(tokens.map(({ text }) => text).join(''), 'X-Repeat: first: value\nx-repeat: second:value')
  assert.deepEqual(tokens.filter(({ kind }) => kind === 'header').map(({ text }) => text), ['X-Repeat', 'x-repeat'])
  assert.deepEqual(tokens.filter(({ kind }) => kind === 'header-separator').map(({ text }) => text), [':', ':'])
})

test('History summaries expose status text and handler states independently of color', () => {
  assert.deepEqual([200, 302, 500].map(historyStatusTone), ['success', 'warning', 'error'])
  assert.deepEqual(['passed', 'failed', 'not-run'].map(historyTestStatusLabel), ['Passed', 'Failed', 'Not run'])

  const output: HandlerOutput = {
    tests: [
      { name: 'works', status: 'passed' },
      { name: 'fails', status: 'failed', message: 'Fixture failure' },
      { name: 'skipped', status: 'not-run' }
    ],
    logs: ['0', 'false', '', 'last line'],
    stopped: true,
    truncated: true
  }
  assert.equal(historyHandlerSummary(output), '1 passed · 1 failed · 1 not run · Handler stopped · Output truncated')
  assert.equal(output.logs.join('\n'), '0\nfalse\n\nlast line')
})

test('handler detail exposes only populated Tests and Console sections', () => {
  const noOutput = historyHandlerDetail()
  assert.equal(noOutput.summary, 'No handler output was saved for this response.')
  assert.equal(noOutput.tests.length, 0)
  assert.equal(noOutput.logs.length, 0)

  const testsOnly = historyHandlerDetail({
    tests: [{ name: 'fixture test', status: 'passed' }], logs: [], stopped: false, truncated: false
  })
  assert.equal(testsOnly.tests.length > 0, true)
  assert.equal(testsOnly.logs.length, 0)

  const logsOnly = historyHandlerDetail({
    tests: [], logs: ['0', 'false', '', 'last'], stopped: false, truncated: false
  })
  assert.equal(logsOnly.tests.length, 0)
  assert.equal(logsOnly.logs.join('\n'), '0\nfalse\n\nlast')

  const both = historyHandlerDetail({
    tests: [{ name: 'fixture test', status: 'failed', message: 'Synthetic failure' }],
    logs: ['fixture log'], stopped: true, truncated: true
  })
  assert.equal(both.tests.length > 0, true)
  assert.equal(both.logs.length > 0, true)
  assert.equal(both.summary.includes('Handler stopped'), true)
  assert.equal(both.summary.includes('Output truncated'), true)
})
