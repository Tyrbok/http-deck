import type { HandlerOutput } from '../src/http/handler-contract'

export type TestsConsolePresentation = {
  isEmptyState: boolean
  showTestsSection: boolean
  showConsole: boolean
  showConsoleDivider: boolean
  showTruncationNotice: boolean
  status: string
  tests: HandlerOutput['tests']
  consoleOutput: string
}

export function testsConsolePresentation(
  output: HandlerOutput | null,
  handlerMessage: string
): TestsConsolePresentation {
  const tests = output?.tests ?? []
  const consoleOutput = output?.logs.join('\n') ?? ''
  const hasTests = tests.length > 0
  const hasConsole = consoleOutput.trim().length > 0
  const showTestsSection = hasTests || hasConsole
  const isEmptyState = !showTestsSection && !handlerMessage && !output?.stopped
  const showTruncationNotice = Boolean(output?.truncated && showTestsSection)

  let status: string
  if (hasTests && output) {
    const passed = tests.filter((item) => item.status === 'passed').length
    const failed = tests.filter((item) => item.status === 'failed').length
    const notRun = tests.filter((item) => item.status === 'not-run').length
    status = [
      `${passed} passed`,
      `${failed} failed`,
      ...(notRun ? [`${notRun} not run`] : []),
      ...(output.stopped ? ['Handler stopped'] : [])
    ].join(' · ')
  } else if (hasConsole) {
    status = [
      ...(output?.stopped ? ['Handler stopped'] : []),
      'No tests recorded for this response.'
    ].join(' · ')
  } else if (output) {
    status = output.stopped
      ? 'Handler stopped before producing output.'
      : 'Handler completed with no tests or console output.'
  } else {
    status = handlerMessage
      ? `Handler did not complete: ${handlerMessage}`
      : 'No handler test results or console output for this response.'
  }

  if (output?.truncated && !showTruncationNotice) {
    status += ' · Handler output was truncated at the configured limit.'
  }

  return {
    isEmptyState,
    showTestsSection,
    showConsole: hasConsole,
    showConsoleDivider: showTestsSection && hasConsole,
    showTruncationNotice,
    status,
    tests,
    consoleOutput
  }
}
