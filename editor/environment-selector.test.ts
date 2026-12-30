import { assert, test } from 'orca/testing'
import type { EnvironmentOption } from '../src/http/environments'
import { environmentKeyAction, EnvironmentSelectorModel, filterEnvironmentOptions } from './environment-selector'

const options: EnvironmentOption[] = [
  { id: 'file:development', name: 'Development', group: 'For File', directory: '.' },
  { id: 'file:staging', name: 'Staging North', group: 'For File', directory: 'service' },
  { id: 'file:production', name: 'Production', group: 'From Whole Project', directory: '.' }
]

function key(name: string) {
  return {
    key: name, defaultPrevented: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false
  }
}

test('printable keys start or refine filtering from picker controls without hijacking button activation', () => {
  assert.equal(environmentKeyAction(key('s'), false, false), 'type')
  assert.equal(environmentKeyAction({ ...key('T'), shiftKey: true }, false, true), 'type')
  assert.equal(environmentKeyAction(key('á'), false, false), 'type')
  assert.equal(environmentKeyAction(key('a'), true, true), undefined)
  assert.equal(environmentKeyAction(key(' '), false, false), undefined)
  assert.equal(environmentKeyAction(key('Enter'), false, true), undefined)
  assert.equal(environmentKeyAction(key('Tab'), false, true), undefined)
})

test('picker keyboard navigation leaves native editing, composition and shortcuts alone', () => {
  assert.equal(environmentKeyAction(key('ArrowDown'), true, true), 'next')
  assert.equal(environmentKeyAction(key('ArrowUp'), false, true), 'previous')
  assert.equal(environmentKeyAction(key('Enter'), true, true), 'confirm')
  assert.equal(environmentKeyAction(key('Escape'), false, false), 'close')
  assert.equal(environmentKeyAction(key('Backspace'), false, true), 'erase')
  assert.equal(environmentKeyAction(key('Backspace'), true, true), undefined)
  assert.equal(environmentKeyAction(key('Backspace'), false, false), undefined)
  assert.equal(environmentKeyAction({ ...key('ArrowUp'), shiftKey: true }, true, true), undefined)
  assert.equal(environmentKeyAction({ ...key('Enter'), isComposing: true }, true, true), undefined)
  assert.equal(environmentKeyAction({ ...key('Escape'), isComposing: true }, true, true), undefined)
  assert.equal(environmentKeyAction({ ...key('f'), ctrlKey: true }, false, false), undefined)
  assert.equal(environmentKeyAction({ ...key('c'), metaKey: true }, false, false), undefined)
  assert.equal(environmentKeyAction({ ...key('a'), altKey: true }, false, false), undefined)
  assert.equal(environmentKeyAction({ ...key('z'), defaultPrevented: true }, false, false), undefined)
})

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

test('a missing saved choice can be filtered down to the last of 500 environments', () => {
  const manyOptions: EnvironmentOption[] = Array.from({ length: 500 }, (_, index) => {
    const number = String(index + 1).padStart(3, '0')
    return { id: `file:team-${number}`, name: `Team ${number}`, group: 'For File', directory: '.' }
  })
  const selector = new EnvironmentSelectorModel()
  selector.sync(manyOptions, 'file:unavailable', false)
  selector.open()
  assert.equal(selector.activeOptionId, null)
  assert.equal(selector.confirm(), null)

  let query = ''
  for (const character of 'M 500') {
    query += character
    selector.setQuery(query)
  }
  assert.deepEqual(selector.visibleOptionIds(), ['file:team-500'])
  assert.equal(selector.confirm(), 'file:team-500')
  selector.setQuery('missing')
  assert.equal(selector.confirm(), null)
  selector.close()
  selector.open()
  assert.equal(selector.query, '')
  assert.equal(selector.visibleOptionIds().length, 501)
  assert.equal(selector.confirm(), null)
})
