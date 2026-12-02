import { assert, test } from 'orca/testing'
import { cardSources, entryKey, isCardSelected, outcome } from './response-cards'
import { parseRequests } from '../src/http/requests'
import type { ResponseEntry } from '../src/responses'

test('card outcomes distinguish every 2xx, redirects, HTTP failures, transport errors and unrun cards', () => {
  const entry: ResponseEntry = { index: 0, title: 'Test', requestHash: 'hash', completedAt: 1, status: 200 }
  assert.equal(outcome(undefined), '')
  for (const status of [200, 201, 204, 299]) assert.equal(outcome({ ...entry, status }), 'success')
  for (const status of [301, 302, 304, 399]) assert.equal(outcome({ ...entry, status }), 'warning')
  for (const status of [100, 400, 404, 422, 500, 503, null]) assert.equal(outcome({ ...entry, status }), 'error')
  assert.equal(entryKey(entry), 'legacy:0')
  assert.equal(entryKey({ ...entry, cardHash: 'identity' }), 'identity')
})

test('card identity is unresolved, independent of environment, and distinguishes names and duplicate positions', () => {
  const source = '### One\nGET https://{{domain}}/users\n### Two\nGET https://{{domain}}/users\n###\n'
  const first = cardSources(parseRequests(source, { domain: 'one.test' }))
  const second = cardSources(parseRequests(source, { domain: 'two.test' }))
  assert.deepEqual(first, second)
  assert.equal(first[0] === first[1], false)
  const duplicates = cardSources(parseRequests(source.replace('### Two', '### One'), { domain: 'one.test' }))
  assert.equal(duplicates[0] === duplicates[1], false)
  assert.equal(duplicates.includes(first[0]), false)
})

test('selection highlights unrun cards and is independent of response ownership and staleness', () => {
  for (const responseFor of [null, 0, 1]) {
    for (const stale of [false, true]) {
      const state = { selected: 1, responseFor, stale, result: null, responses: [] }
      assert.equal(isCardSelected(state, 0), false)
      assert.equal(isCardSelected(state, 1), true)
    }
  }
})
