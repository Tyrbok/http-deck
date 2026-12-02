import { assert, test } from 'orca/testing'
import { requestViewText, requestViewTokens } from './request-view'
import { parseRequests } from '../src/http/requests'
import { requestText } from './request'

test('request view hides each exact occurrence and reveals only the selected captured value', () => {
  const [block] = parseRequests(
    'POST https://example.test/items?q={{query}}&again={{query}}\nX-Token: {{token}}\n\n{"value":"{{query}}","literal":"<b>captured</b>"}',
    { query: '<b>captured</b>', token: 'shared' }
  )
  const text = requestText(block.request!)
  const variables = block.requestVariables!
  const hidden = requestViewTokens(text, variables, variables.map(() => false))
  const hiddenText = hidden.map(({ text }) => text).join('')
  assert.equal(hiddenText, [
    'POST https://example.test/items?q={{query}}&again={{query}}',
    'X-Token: {{token}}',
    '',
    '{"value":"{{query}}","literal":"<b>captured</b>"}'
  ].join('\n'))
  assert.equal(hiddenText.split('<b>captured</b>').length - 1, 1)
  const mixed = requestViewTokens(text, variables, [true, false, false, false])
  assert.equal(mixed.filter(({ variableIndex }) => variableIndex === 0)[0].text, '<b>captured</b>')
  assert.equal(mixed.filter(({ variableIndex }) => variableIndex === 1)[0].text, '{{query}}')
  assert.equal(mixed.filter(({ variableIndex }) => variableIndex === 2)[0].text, '{{token}}')
  assert.equal(mixed.filter(({ variableIndex }) => variableIndex === 3)[0].text, '{{query}}')
  assert.equal(mixed.map(({ text }) => text).join('').split('<b>captured</b>').length - 1, 2)
  assert.equal(mixed.map(({ text }) => text).join('').includes('<script>'), false)
})

test('copy text contains hidden placeholders and only explicitly revealed resolved values', () => {
  const [block] = parseRequests(
    'GET https://example.test?one={{first}}&two={{second}}&literal=FICTIONAL_TOKEN',
    { first: 'FICTIONAL_TOKEN', second: 'FICTIONAL_SECOND' }
  )
  const text = requestText(block.request!)
  const variables = block.requestVariables!
  assert.equal(
    requestViewText(text, variables, [false, false]),
    'GET https://example.test?one={{first}}&two={{second}}&literal=FICTIONAL_TOKEN'
  )
  assert.equal(
    requestViewText(text, variables, [true, false]),
    'GET https://example.test?one=FICTIONAL_TOKEN&two={{second}}&literal=FICTIONAL_TOKEN'
  )
  assert.equal(
    requestViewText(text, variables, [true, true]),
    'GET https://example.test?one=FICTIONAL_TOKEN&two=FICTIONAL_SECOND&literal=FICTIONAL_TOKEN'
  )
  assert.equal(
    requestViewText('GET https://example.test/plain', [], []),
    'GET https://example.test/plain'
  )
})

test('empty variables have a visible hidden name and an explicit revealed state', () => {
  const [block] = parseRequests('GET https://example.test/{{empty}}', { empty: '' })
  const text = requestText(block.request!)
  const hidden = requestViewTokens(text, block.requestVariables!, [false])
  const shown = requestViewTokens(text, block.requestVariables!, [true])
  assert.equal(hidden.find(({ variableIndex }) => variableIndex === 0)?.text, '{{empty}}')
  assert.equal(shown.find(({ variableIndex }) => variableIndex === 0)?.text, 'Empty value')
  assert.equal(requestViewText(text, block.requestVariables!, [true]), 'GET https://example.test/Empty value')
})
