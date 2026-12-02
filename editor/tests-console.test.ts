import { assert, test } from 'orca/testing'
import type { HandlerOutput } from '../src/http/handler-contract'
import { testsConsolePresentation } from './tests-console'

const output = (overrides: Partial<HandlerOutput> = {}): HandlerOutput => ({
  tests: [],
  logs: [],
  truncated: false,
  stopped: false,
  ...overrides
})

test('no tests and no console output show one discreet empty message', () => {
  const view = testsConsolePresentation(null, '')

  assert.equal(view.isEmptyState, true)
  assert.equal(view.showTestsSection, false)
  assert.equal(view.showConsole, false)
  assert.equal(view.showConsoleDivider, false)
  assert.equal(view.status, 'No handler test results or console output for this response.')
  assert.deepEqual(view.tests, [])
  assert.equal(view.consoleOutput, '')
})

test('tests without console output show the summary and results only', () => {
  const tests: HandlerOutput['tests'] = [
    { name: 'response is valid', status: 'passed' },
    { name: 'intentional failure', status: 'failed', message: 'Expected failure.' },
    { name: 'pending check', status: 'not-run' }
  ]
  const view = testsConsolePresentation(output({ tests }), '')

  assert.equal(view.isEmptyState, false)
  assert.equal(view.showTestsSection, true)
  assert.equal(view.status, '1 passed · 1 failed · 1 not run')
  assert.deepEqual(view.tests, tests)
  assert.equal(view.showConsole, false)
  assert.equal(view.showConsoleDivider, false)
})

test('console output without tests shows a tests empty message and console section', () => {
  const view = testsConsolePresentation(output({ logs: ['First line', 'Second line'] }), '')

  assert.equal(view.isEmptyState, false)
  assert.equal(view.showTestsSection, true)
  assert.equal(view.status, 'No tests recorded for this response.')
  assert.equal(view.showConsole, true)
  assert.equal(view.showConsoleDivider, true)
  assert.equal(view.consoleOutput, 'First line\nSecond line')
})

test('tests and console output preserve failed details and original log spacing', () => {
  const tests: HandlerOutput['tests'] = [
    { name: 'check failed', status: 'failed', message: 'Keep this explanation.' }
  ]
  const view = testsConsolePresentation(output({
    tests,
    logs: ['  first line', 'second line  ']
  }), '')

  assert.equal(view.status, '0 passed · 1 failed')
  assert.deepEqual(view.tests, tests)
  assert.equal(view.showConsole, true)
  assert.equal(view.showConsoleDivider, true)
  assert.equal(view.consoleOutput, '  first line\nsecond line  ')
})

test('empty and whitespace-only logs do not create a console section', () => {
  const view = testsConsolePresentation(output({ logs: ['', ' \n\t'] }), '')

  assert.equal(view.showTestsSection, false)
  assert.equal(view.showConsole, false)
  assert.equal(view.showConsoleDivider, false)
  assert.equal(view.status, 'Handler completed with no tests or console output.')
})

test('visible falsey-looking strings remain console output', () => {
  const view = testsConsolePresentation(output({ logs: ['0', 'false'] }), '')

  assert.equal(view.showConsole, true)
  assert.equal(view.consoleOutput, '0\nfalse')
})

test('handler errors are not replaced with the empty state', () => {
  const view = testsConsolePresentation(null, 'The handler runtime is unavailable.')

  assert.equal(view.isEmptyState, false)
  assert.equal(view.showTestsSection, false)
  assert.equal(view.status, 'Handler did not complete: The handler runtime is unavailable.')
})

test('truncation remains visible when there are no rendered tests or logs', () => {
  const view = testsConsolePresentation(output({ truncated: true }), '')

  assert.equal(view.showTruncationNotice, false)
  assert.ok(view.status.includes('Handler completed with no tests or console output.'))
  assert.ok(view.status.includes('Handler output was truncated at the configured limit.'))
})
