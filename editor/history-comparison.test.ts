import { assert, test } from 'orca/testing'
import {
  bodyComparisonNotice, diffBodies, diffLinePresentation, MAX_DIFF_CELLS, MAX_DIFF_LINES, MAX_DIFF_LINE_LENGTH,
  presentComparisonBodies, prettyJsonBodies, type ComparedResponses
} from './history-comparison'

test('body diff aligns replacements, insertions, deletions and context without changing captured text', () => {
  const before = 'stay\r\nold \nremove\nkeep\r<script>literal</script>\n'
  const after = 'stay\r\nnew\nkeep\r<script>literal</script>\nextra'
  const diff = diffBodies(before, after)
  assert.equal(diff.kind, 'lines')
  if (diff.kind !== 'lines') return

  assert.deepEqual(diff.rows, [
    { baseline: 0, comparison: 0, unchanged: true },
    { baseline: 1, comparison: 1, unchanged: false },
    { baseline: 2, comparison: null, unchanged: false },
    { baseline: 3, comparison: 2, unchanged: true },
    { baseline: 4, comparison: 3, unchanged: true },
    { baseline: null, comparison: 4, unchanged: false }
  ])
  for (const [side, body] of [['baseline', before], ['comparison', after]] as const) {
    assert.equal(diff.rows.map((row) => row[side] === null ? '' : diff[side][row[side]]).join(''), body)
  }
})

test('body diff distinguishes empty bodies, whitespace and line endings', () => {
  assert.deepEqual(diffBodies('', ''), { kind: 'identical' })
  assert.deepEqual(diffBodies(' \t\n', ' \t\n'), { kind: 'identical' })
  assert.deepEqual(diffBodies('', '\n'), {
    kind: 'lines', baseline: [], comparison: ['\n'],
    rows: [{ baseline: null, comparison: 0, unchanged: false }]
  })
  for (const after of [' x\n', 'x \n', 'x\t\n', 'x\r\n', 'x\r', 'x']) {
    const diff = diffBodies('x\n', after)
    assert.equal(diff.kind, 'lines')
    if (diff.kind !== 'lines') continue
    assert.equal(diff.comparison.join(''), after)
    assert.deepEqual(diff.rows, [{ baseline: 0, comparison: 0, unchanged: false }])
  }
  assert.deepEqual(diffLinePresentation('<script>literal</script> \t\r\n'),
    { text: '<script>literal</script> \t', ending: 'CRLF', trailing: '2 trailing whitespace' })
  assert.deepEqual(diffLinePresentation('x'), { text: 'x', ending: 'No EOL', trailing: '' })
  assert.deepEqual(diffLinePresentation('x\r'), { text: 'x', ending: 'CR', trailing: '' })
})

test('same available text is never labeled an identical full body when either response is truncated', () => {
  assert.equal(bodyComparisonNotice('identical', false, false), 'Response bodies are identical.')
  for (const [baseline, comparison] of [[true, false], [false, true], [true, true]]) {
    assert.equal(bodyComparisonNotice('identical', baseline, comparison),
      'The available body text matches; full responses were not compared.')
    assert.equal(bodyComparisonNotice('lines', baseline, comparison).includes('Only the available body text'), true)
    assert.equal(bodyComparisonNotice('limited', baseline, comparison).includes('Available body text'), true)
  }
})

test('line, line length and edit table limits fall back only when needed', () => {
  const manyLines = 'same\n'.repeat(MAX_DIFF_LINES)
  assert.equal(diffBodies(manyLines, manyLines).kind, 'identical')
  assert.equal(diffBodies(manyLines, manyLines + 'one more').kind, 'limited')
  assert.equal(diffBodies('x'.repeat(MAX_DIFF_LINE_LENGTH + 1), 'short').kind, 'limited')
  const tableWidth = Math.floor(Math.sqrt(MAX_DIFF_CELLS))
  const before = 'left\n'.repeat(tableWidth)
  const after = 'right\n'.repeat(tableWidth)
  assert.equal(diffBodies(before, after).kind, 'limited')
  assert.equal(diffBodies(before, 'right\n'.repeat(tableWidth - 2)).kind, 'lines')
  const context = 'same\n'.repeat(MAX_DIFF_LINES - 1)
  const trimmed = diffBodies(context + 'before', context + 'after')
  assert.equal(trimmed.kind, 'lines')
  if (trimmed.kind === 'lines') {
    assert.equal(trimmed.rows.length, MAX_DIFF_LINES)
    assert.equal(trimmed.rows.at(-1)?.unchanged, false)
  }
})

function savedBodies(baseline: string, comparison: string): ComparedResponses {
  const response = { status: 200, statusText: 'OK', completedAt: 0, durationMs: 1, truncated: false }
  return { baseline: { ...response, body: baseline }, comparison: { ...response, body: comparison } }
}

test('Pretty JSON changes only whitespace outside strings and preserves exact JSON tokens', () => {
  const string = String.raw`"one  two: [ ] { } \"x\" \/ \u2028 \\"`
  const source = ` \r\n{ "10":9007199254740993,"2":-0, "n" : 10e+007 , "n":[{},[],${string}] }\n`
  const expected = `{
  "10": 9007199254740993,
  "2": -0,
  "n": 10e+007,
  "n": [
    {},
    [],
    ${string}
  ]
}`
  assert.deepEqual(prettyJsonBodies(savedBodies(source, ' \tfalse\n')), { baseline: expected, comparison: 'false' })
})

test('Pretty JSON reports formatting-only changes without changing the raw comparison', () => {
  const pair = savedBodies('{"id":1,"label":"my  widget"}', '{\r\n "id": 1, "label": "my  widget"\r\n}')
  const formatted = prettyJsonBodies(pair)
  assert.ok(formatted)
  const pretty = presentComparisonBodies(pair, formatted)
  assert.equal(pretty.diff.kind, 'identical')
  assert.equal(pretty.notice, 'Only formatting differs.')
  const raw = presentComparisonBodies(pair, null)
  assert.equal(raw.diff.kind, 'lines')
  assert.deepEqual(raw.bodies, { baseline: pair.baseline.body, comparison: pair.comparison.body })
})

test('Pretty JSON shows changed fields independently and does not normalize strings or key order', () => {
  const pair = savedBodies('{"id":1,"status":"draft","legacy":true}', '{"id":1,"status":"published"}')
  const formatted = presentComparisonBodies(pair, prettyJsonBodies(pair))
  const diff = formatted.diff
  assert.equal(diff.kind, 'lines')
  if (diff.kind === 'lines') {
    assert.deepEqual(diff.rows
      .filter((row) => row.unchanged && row.baseline !== null)
      .map((row) => diff.baseline[row.baseline!]), ['{\n', '  "id": 1,\n', '}'])
  }
  for (const [before, after] of [
    ['{"id":1,"name":"widget"}', '{"name":"widget","id":1}'],
    ['"one  two"', '"one two"'],
    [String.raw`"\u0061"`, '"a"']
  ]) {
    const different = savedBodies(before, after)
    assert.equal(presentComparisonBodies(different, prettyJsonBodies(different)).diff.kind, 'lines')
  }
})

test('Pretty JSON is not available for invalid, truncated or over-budget JSON', () => {
  for (const invalid of ['', ' \n\t', '{"missing":}', '[1,]', '<h1>not JSON</h1>', '['.repeat(500) + '0' + ']'.repeat(500)]) {
    assert.equal(prettyJsonBodies(savedBodies(invalid, '{}')), null)
    assert.equal(prettyJsonBodies(savedBodies('{}', invalid)), null)
  }
  for (const side of ['baseline', 'comparison'] as const) {
    const pair = savedBodies('{}', '{"a":1}')
    pair[side].truncated = true
    assert.equal(prettyJsonBodies(pair), null)
  }
})

test('Pretty JSON keeps the formatted bodies visible if the line diff budget is exceeded', () => {
  const many = JSON.stringify(Array.from({ length: MAX_DIFF_LINES + 1 }, () => 'unchanged'))
  const pair = savedBodies(many, many.replace('unchanged', 'updated'))
  const formatted = prettyJsonBodies(pair)
  assert.ok(formatted)
  const presentation = presentComparisonBodies(pair, formatted)
  assert.equal(presentation.diff.kind, 'limited')
  assert.equal(presentation.notice, 'These bodies exceed the line diff budget. Formatted JSON is shown without a diff.')
  assert.equal(presentation.bodies.comparison.includes('\n  "updated",\n'), true)
})
