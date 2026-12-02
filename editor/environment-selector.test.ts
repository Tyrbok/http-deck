import { assert, test } from 'orca/testing'
import type { EnvironmentOption } from '../src/http/environments'
import { EnvironmentSelectorModel, filterEnvironmentOptions } from './environment-selector'

const options: EnvironmentOption[] = [
  { id: 'file:development', name: 'Development', group: 'For File', directory: '.' },
  { id: 'file:staging', name: 'Staging North', group: 'For File', directory: 'service' },
  { id: 'file:production', name: 'Production', group: 'From Whole Project', directory: '.' }
]

test('environment search trims outer spaces and matches names without case sensitivity', () => {
  assert.deepEqual(filterEnvironmentOptions(options, '  nOrTh  ').map(({ id }) => [id]), [['file:staging']])
  assert.deepEqual(filterEnvironmentOptions(options, 'missing'), [])
  assert.deepEqual(filterEnvironmentOptions(options, '   ').map(({ id }) => id), options.map(({ id }) => id))
})

test('selector keeps selection separate from active navigation and confirms only explicitly', () => {
  const selector = new EnvironmentSelectorModel()
  selector.sync(options, 'file:development', false)
  assert.equal(selector.open(), true)
  assert.equal(selector.query, '')
  assert.equal(selector.activeOptionId, 'file:development')

  selector.setQuery('staging')
  assert.equal(selector.activeOptionId, 'file:staging')
  assert.equal(selector.confirm(), 'file:staging')
  assert.equal(selector.confirm(), 'file:staging')

  selector.setQuery('no match')
  assert.equal(selector.activeOptionId, null)
  assert.equal(selector.confirm(), null)
  assert.deepEqual(selector.filteredOptions(), [])
  assert.deepEqual(selector.visibleOptionIds(), [])
  assert.equal(selector.moveActive(1), null)
  assert.equal(selector.confirm(), null)

  selector.setQuery('environment')
  assert.deepEqual(selector.visibleOptionIds(), [''])
  assert.equal(selector.confirm(), '')
})

test('selector allows opening with an empty environment collection', () => {
  const selector = new EnvironmentSelectorModel()
  selector.sync([], '', false)

  assert.equal(selector.open(), true)
  assert.equal(selector.isOpen, true)
  assert.deepEqual(selector.filteredOptions(), [])
  assert.equal(selector.confirm(), '')

  selector.setQuery('unavailable')
  assert.deepEqual(selector.visibleOptionIds(), [])
  assert.equal(selector.confirm(), null)
})

test('No environment participates in search and disappears when it does not match', () => {
  const selector = new EnvironmentSelectorModel()
  selector.sync(options, 'file:production', false)
  selector.open()

  selector.setQuery('production')
  assert.deepEqual(selector.visibleOptionIds(), ['file:production'])
  assert.equal(selector.confirm(), 'file:production')

  selector.setQuery('no environment')
  assert.deepEqual(selector.visibleOptionIds(), [''])
  assert.equal(selector.confirm(), '')

  selector.setQuery('missing')
  assert.deepEqual(selector.visibleOptionIds(), [])
  assert.equal(selector.confirm(), null)
})

test('clearing a filter restores every option and the confirmed selection as the active option', () => {
  const selector = new EnvironmentSelectorModel()
  selector.sync(options, 'file:production', false)
  selector.open()

  selector.setQuery('staging')
  assert.deepEqual(selector.visibleOptionIds(), ['file:staging'])
  assert.equal(selector.activeOptionId, 'file:staging')

  selector.setQuery('no matching environment')
  assert.deepEqual(selector.visibleOptionIds(), [])
  assert.equal(selector.activeOptionId, null)

  selector.setQuery('')
  assert.deepEqual(selector.visibleOptionIds(), ['', ...options.map(({ id }) => id)])
  assert.equal(selector.activeOptionId, 'file:production')
  assert.equal(selector.confirm(), 'file:production')
})

test('loading leaves the selector open but blocks navigation and confirmation of stale options', () => {
  const selector = new EnvironmentSelectorModel()
  selector.sync(options, 'file:development', false)
  selector.open()
  selector.setActive('file:production')

  assert.equal(selector.sync(options, 'file:development', false, true), false)
  assert.equal(selector.isOpen, true)
  assert.equal(selector.activeOptionId, null)
  assert.equal(selector.moveActive(1), null)
  assert.equal(selector.setActive('file:staging'), false)
  assert.equal(selector.confirm(), null)

  const reloadedOptions = [...options]
  assert.equal(selector.sync(reloadedOptions, 'file:development', false, false), true)
  assert.equal(selector.isOpen, false)
  assert.equal(selector.confirm(), null)
})

test('selector offers No environment and closes/reset state when its context changes', () => {
  const selector = new EnvironmentSelectorModel()
  selector.sync(options, 'file:production', false)
  selector.open()
  selector.setActive('file:development')
  const nextContext = [...options]
  assert.equal(selector.sync(nextContext, 'file:production', false), true)
  assert.equal(selector.isOpen, false)
  assert.equal(selector.query, '')
  assert.equal(selector.activeOptionId, null)
  assert.equal(selector.confirm(), null)
  assert.equal(selector.open(), true)
  assert.equal(selector.moveActive(-1), 'file:staging')
  assert.equal(selector.moveActive(-1), 'file:development')
  assert.equal(selector.moveActive(-1), '')
})
