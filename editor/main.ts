import type {} from '../src/protocol'
import { createController, type EditorState } from './controller'
import { responseTokens } from './response'
import { testsConsolePresentation } from './tests-console'
import { writeClipboard } from './clipboard'
import { createHistory } from './history'
import { createProjectEnvironments } from './project-environments'
import { isCardSelected, outcome } from './response-cards'
import { createProjectGlobals } from './project-globals'
import { environmentDetails } from './environment-details'
import { createEnvironmentPreferences } from './environment-preference'
import { createWorkspaceHistory } from './http-history'
import { environmentName } from '../src/http/environment-preference-contract'
import { EnvironmentSelectorModel } from './environment-selector'
import { requestTokens } from './request-highlight'
import {
  historyBodyAvailable, historyBodyTokens, historyHandlerDetail, historyHeaderTokens, historyStatusTone,
  historyTestStatusLabel
} from './history-detail'
import { createRequestViewer } from './request-view'
import { requestText } from './request'
import { createResultTabState } from './result-tabs'
import { createHistoryComparisonView } from './history-comparison-view'

function element<T extends Element>(id: string): T {
  const found = document.getElementById(id)
  if (!found) throw new Error(`Missing editor element: ${id}`)
  return found as T
}

const requests = element<HTMLDivElement>('requests')
const requestCount = element<HTMLSpanElement>('request-count')
const copy = element<HTMLButtonElement>('copy')
const wrapLines = element<HTMLButtonElement>('wrap-lines')
const historyHint = element<HTMLSpanElement>('history-hint')
const historyStatus = element<HTMLSpanElement>('history-status')
const runHistoryStatus = element<HTMLSpanElement>('run-history-status')
const responseTime = element<HTMLSpanElement>('response-time')
const copyStatus = element<HTMLSpanElement>('copy-status')
const responseRequest = element<HTMLSpanElement>('response-request')
const responseContext = element<HTMLDivElement>('response-context')
const responseMemory = element<HTMLDivElement>('response-memory')
const editorToolbar = element<HTMLElement>('editor-toolbar')
const responseHeading = element<HTMLDivElement>('response-heading')
const responseTab = element<HTMLButtonElement>('response-tab')
const requestTab = element<HTMLButtonElement>('request-tab')
const testsConsoleTab = element<HTMLButtonElement>('tests-console-tab')
const responsePanel = element<HTMLDivElement>('response-panel')
const requestPanel = element<HTMLDivElement>('request-panel')
const testsConsolePanel = element<HTMLDivElement>('tests-console-panel')
const testsConsoleHeading = element<HTMLHeadingElement>('tests-console-heading')
const testsConsoleStatus = element<HTMLParagraphElement>('tests-console-status')
const testsConsoleHistoryStatus = element<HTMLParagraphElement>('tests-console-history-status')
const testsConsoleResults = element<HTMLDivElement>('tests-console-results')
const testsConsoleTruncated = element<HTMLParagraphElement>('tests-console-truncated')
const testsConsoleConsole = element<HTMLDivElement>('tests-console-console')
const testsConsoleOutput = element<HTMLPreElement>('tests-console-output')
const responseTools = element<HTMLDivElement>('response-tools')
const body = element<HTMLPreElement>('response')
const message = element<HTMLDivElement>('message')
const metadata = element<HTMLSpanElement>('metadata')
const headers = element<HTMLPreElement>('headers')
const headersSection = element<HTMLDetailsElement>('headers-section')
const executedRequest = element<HTMLPreElement>('executed-request')
const executedRequestToggle = element<HTMLButtonElement>('executed-request-toggle')
const executedRequestCopy = element<HTMLButtonElement>('executed-request-copy')
const executedRequestCopyStatus = element<HTMLSpanElement>('executed-request-copy-status')
const requestEnvironment = element<HTMLParagraphElement>('request-environment')
const requestVariableInfo = element<HTMLParagraphElement>('request-variable-info')
const environmentPicker = element<HTMLDivElement>('environment-picker')
const environmentTrigger = element<HTMLButtonElement>('environment-trigger')
const environmentValue = element<HTMLSpanElement>('environment-value')
const environmentDropdown = element<HTMLDivElement>('environment-dropdown')
const environmentSearchRow = element<HTMLDivElement>('environment-search-row')
const environmentSearch = element<HTMLInputElement>('environment-search')
const environmentSearchClear = element<HTMLButtonElement>('environment-search-clear')
const environmentNoEnvironment = element<HTMLButtonElement>('environment-no-environment')
const environmentCurrentValue = element<HTMLSpanElement>('environment-current-value')
const environmentOptionsList = element<HTMLDivElement>('environment-options')
const environmentUnavailable = element<HTMLParagraphElement>('environment-unavailable')
const environmentEmpty = element<HTMLParagraphElement>('environment-empty')
const environmentNoMatches = element<HTMLParagraphElement>('environment-no-matches')
const workspaceHistoryToggle = element<HTMLButtonElement>('workspace-history-toggle')
const workspaceHistoryClose = element<HTMLButtonElement>('workspace-history-close')
const editorNormalView = element<HTMLDivElement>('editor-normal-view')
const workspaceHistoryPanel = element<HTMLSectionElement>('workspace-history')
const workspaceHistoryContent = element<HTMLDivElement>('workspace-history-content')
const openHistoryComparison = element<HTMLButtonElement>('open-history-comparison')
const workspaceHistoryCount = element<HTMLSpanElement>('workspace-history-count')
const clearHistory = element<HTMLButtonElement>('clear-history')
const workspaceHistoryStatus = element<HTMLParagraphElement>('workspace-history-status')
const workspaceHistoryList = element<HTMLDivElement>('workspace-history-list')
const workspaceHistoryEmpty = element<HTMLParagraphElement>('workspace-history-empty')
const workspaceHistoryCapture = element<HTMLDivElement>('workspace-history-capture')
const workspaceHistorySummary = element<HTMLParagraphElement>('workspace-history-summary')
const workspaceHistoryRequest = element<HTMLPreElement>('workspace-history-request')
const workspaceHistoryEnvironment = element<HTMLParagraphElement>('workspace-history-environment')
const workspaceHistoryVariableInfo = element<HTMLParagraphElement>('workspace-history-variable-info')
const workspaceHistoryRequestToggle = element<HTMLButtonElement>('workspace-history-request-toggle')
const workspaceHistoryRequestCopy = element<HTMLButtonElement>('workspace-history-request-copy')
const workspaceHistoryRequestCopyStatus = element<HTMLSpanElement>('workspace-history-request-copy-status')
const workspaceHistoryHeaders = element<HTMLPreElement>('workspace-history-headers')
const workspaceHistoryHeadersEmpty = element<HTMLParagraphElement>('workspace-history-headers-empty')
const workspaceHistoryBody = element<HTMLPreElement>('workspace-history-body')
const workspaceHistoryBodyEmpty = element<HTMLParagraphElement>('workspace-history-body-empty')
const workspaceHistoryTruncated = element<HTMLParagraphElement>('workspace-history-truncated')
const workspaceHistoryHandlerStatus = element<HTMLParagraphElement>('workspace-history-handler-status')
const workspaceHistoryTestsSection = element<HTMLElement>('workspace-history-tests-section')
const workspaceHistoryHandlerTests = element<HTMLPreElement>('workspace-history-handler-tests')
const workspaceHistoryLogsSection = element<HTMLElement>('workspace-history-logs-section')
const workspaceHistoryHandlerLogs = element<HTMLPreElement>('workspace-history-handler-logs')
const clearHistoryDialog = element<HTMLDialogElement>('clear-history-dialog')
const cancelClearHistory = element<HTMLButtonElement>('cancel-clear-history')
const confirmClearHistory = element<HTMLButtonElement>('confirm-clear-history')
const reloadEnvironments = element<HTMLButtonElement>('reload-environments')
const environmentInfo = element<HTMLButtonElement>('environment-info')
const environmentDialog = element<HTMLDialogElement>('environment-dialog')
const environmentSummary = element<HTMLParagraphElement>('environment-summary')
const environmentDirective = element<HTMLElement>('environment-directive')
const environmentRoot = element<HTMLElement>('environment-root')
const environmentDirectories = element<HTMLUListElement>('environment-directories')
const environmentFiles = element<HTMLUListElement>('environment-files')
const environmentSelection = element<HTMLParagraphElement>('environment-selection')
const environmentRules = element<HTMLUListElement>('environment-rules')
const environmentLoadingIcon = element<SVGElement>('environment-loading-icon')
const environmentWarningIcon = element<SVGElement>('environment-warning-icon')
const environmentDetailsIcon = element<SVGElement>('environment-details-icon')
const environmentInfoStatus = element<HTMLSpanElement>('environment-info-status')
let previousDetails = ''
const environmentSelector = new EnvironmentSelectorModel()
let environmentSearchVisible = false
let renderedEnvironmentOptions: EditorState['environmentOptions'] | undefined
let renderedEnvironmentQuery = ''
let renderedEnvironmentState = ''
let previousRequests: EditorState['requests'] | undefined
let previousWorkspaceHistoryEntries: EditorState['workspaceHistoryEntries'] | undefined
let historyButtons: HTMLButtonElement[] = []
let previousResult: EditorState['result'] | undefined
let cards: { container: HTMLElement; button: HTMLButtonElement; number: HTMLSpanElement }[] = []
let controller: ReturnType<typeof createController> | undefined
const renderHistoryComparison = createHistoryComparisonView({
  panel: element('history-comparison'),
  baseline: element('comparison-baseline'),
  comparison: element('comparison-target'),
  filter: element('history-comparison-filter'),
  filterScope: element('history-comparison-scope'),
  exit: element('close-history-comparison'),
  notice: element('history-comparison-notice'),
  columns: element('history-comparison-columns'),
  format: element('history-comparison-format'),
  raw: element('comparison-raw'),
  pretty: element('comparison-pretty')
}, {
  pick: (id) => { void controller?.chooseHistoryComparisonEntry(id) },
  setShowAll: (showAll) => { void controller?.setHistoryComparisonShowAll(showAll) },
  exit: () => controller?.closeHistoryComparison()
})
let historyComparisonVisible = false
let responseAvailable = false
let previousWorkspaceHistoryVisible = false
let previousWorkspaceScopeKey = ''
const executedRequestViewer = createRequestViewer(
  executedRequest, executedRequestToggle, executedRequestCopy, writeClipboard, requestVariableInfo, executedRequestCopyStatus
)
const workspaceHistoryRequestViewer = createRequestViewer(
  workspaceHistoryRequest, workspaceHistoryRequestToggle, workspaceHistoryRequestCopy, writeClipboard,
  workspaceHistoryVariableInfo, workspaceHistoryRequestCopyStatus
)
const resultTabs = createResultTabState((index) => { void controller?.run(index) })

function selectResponseTab(tab: HTMLButtonElement, focus = false) {
  const tabs = [responseTab, requestTab, testsConsoleTab]
  const panels = [responsePanel, requestPanel, testsConsolePanel]
  const selected = tabs.indexOf(tab)
  resultTabs.select(selected === 1 ? 'request' : selected === 2 ? 'tests-console' : 'response')
  if (resultTabs.selected !== 'request') executedRequestViewer.reset()
  tabs.forEach((item, index) => {
    item.setAttribute('aria-selected', String(index === selected))
    item.tabIndex = index === selected ? 0 : -1
    panels[index].hidden = !responseAvailable || index !== selected
  })
  if (focus) tab.focus()
}

function activeEnvironmentButton(id: string | null, focus = false) {
  const buttons = [...environmentPicker.querySelectorAll<HTMLButtonElement>('[data-environment-id]')]
  for (const button of buttons) {
    const active = id !== null && button.dataset.environmentId === id
    button.dataset.active = String(active)
    button.tabIndex = active ? 0 : -1
    if (active) {
      if (focus) button.focus()
      button.scrollIntoView({ block: 'nearest' })
    }
  }
}

function renderEnvironmentOptions(state: EditorState) {
  environmentOptionsList.replaceChildren()
  let optionIndex = 0
  const appendOption = (id: string, name: string) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'environment-option'
    button.id = `environment-option-${optionIndex++}`
    button.setAttribute('aria-pressed', String(state.environment === id))
    button.disabled = state.environmentBusy || state.environmentPreferenceBusy
    button.tabIndex = -1
    button.dataset.environmentId = id
    const label = document.createElement('span')
    label.className = 'environment-option-name'
    label.textContent = name
    const check = document.createElement('span')
    check.className = 'environment-option-check'
    check.setAttribute('aria-hidden', 'true')
    check.textContent = '✓'
    button.append(label, check)
    button.addEventListener('pointermove', () => {
      if (environmentSelector.setActive(id)) {
        activeEnvironmentButton(id)
        renderedEnvironmentState = JSON.stringify([
          environmentSelector.isOpen, environmentSelector.query, environmentSelector.activeOptionId,
          state.environmentBusy || state.environmentPreferenceBusy, state.environment
        ])
      }
    })
    button.addEventListener('click', () => {
      chooseEnvironment(id)
    })
    environmentOptionsList.append(button)
  }
  const visibleOptionIds = environmentSelector.visibleOptionIds()
  environmentNoEnvironment.hidden = !visibleOptionIds.includes('')
  environmentNoEnvironment.disabled = state.environmentBusy || state.environmentPreferenceBusy
  environmentNoEnvironment.setAttribute('aria-pressed', String(state.environment === ''))
  const filteredOptions = environmentSelector.filteredOptions()
  for (const item of filteredOptions) appendOption(item.id, item.name)
  environmentEmpty.hidden = state.environmentBusy || state.environmentOptions.length > 0 || Boolean(environmentSelector.query.trim())
  environmentNoMatches.hidden = state.environmentBusy || !environmentSelector.query.trim() || visibleOptionIds.length > 0
  activeEnvironmentButton(environmentSelector.activeOptionId)
}

function renderEnvironmentSelector(state: EditorState, details = environmentDetails(state)) {
  const missing = Boolean(state.environment && !state.environmentOptions.some((option) => option.id === state.environment))
  const disabled = !state.ready || state.historyBusy
  const busy = state.environmentBusy || state.environmentPreferenceBusy
  const wasOpen = environmentSelector.isOpen
  const contextChanged = environmentSelector.sync(state.environmentOptions, state.environment, disabled, busy)
  if (contextChanged) environmentSearchVisible = false
  environmentTrigger.disabled = disabled
  environmentTrigger.setAttribute('aria-expanded', String(environmentSelector.isOpen))
  environmentDropdown.hidden = !environmentSelector.isOpen
  environmentSearchRow.hidden = !environmentSearchVisible
  environmentSearchClear.hidden = !environmentSelector.query
  environmentDropdown.dataset.filtering = String(Boolean(environmentSelector.query))
  const selected = state.environmentOptions.find((option) => option.id === state.environment)
  const value = busy ? 'Checking…' : missing ? `Unavailable: ${environmentName(state.environment)}`
    : selected ? selected.name : 'No environment'
  environmentCurrentValue.textContent = value
  environmentValue.textContent = value
  const warning = details.tone === 'warning' ? ` Environment setup warning: ${details.label}.` : ''
  const unavailable = missing ? ' The saved workspace choice is unavailable.' : ''
  environmentTrigger.setAttribute('aria-label', `Run with: ${value}.${warning}${unavailable}`)
  environmentTrigger.title = environmentTrigger.getAttribute('aria-label') ?? ''
  environmentUnavailable.hidden = !missing || !environmentSelector.isOpen
  environmentUnavailable.textContent = missing
    ? `Unavailable: ${environmentName(state.environment)}. This saved workspace choice is not in the current environment collection.`
    : ''

  const selectorState = JSON.stringify([
    environmentSelector.isOpen, environmentSelector.query, environmentSelector.activeOptionId, busy, state.environment
  ])
  if (contextChanged || state.environmentOptions !== renderedEnvironmentOptions ||
    environmentSelector.query !== renderedEnvironmentQuery || selectorState !== renderedEnvironmentState) {
    renderedEnvironmentOptions = state.environmentOptions
    renderedEnvironmentQuery = environmentSelector.query
    renderedEnvironmentState = selectorState
    if (environmentSearch.value !== environmentSelector.query) environmentSearch.value = environmentSelector.query
    renderEnvironmentOptions(state)
  } else {
    environmentNoEnvironment.setAttribute('aria-pressed', String(state.environment === ''))
    for (const button of environmentOptionsList.querySelectorAll<HTMLButtonElement>('[data-environment-id]')) {
      button.setAttribute('aria-pressed', String(button.dataset.environmentId === state.environment))
    }
    activeEnvironmentButton(environmentSelector.activeOptionId)
  }
  if (contextChanged && wasOpen) {
    if (!disabled) environmentTrigger.focus()
    else if (environmentPicker.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
  }
}

function chooseEnvironment(id: string) {
  const state = controller?.state
  if (!state || !state.ready || state.historyBusy || state.environmentBusy || state.environmentPreferenceBusy ||
    id !== '' && !state.environmentOptions.some((option) => option.id === id)) return
  environmentSelector.close()
  renderEnvironmentSelector(state)
  environmentTrigger.focus()
  controller?.setEnvironment(id)
}

for (const tab of [responseTab, requestTab, testsConsoleTab]) {
  tab.addEventListener('click', () => selectResponseTab(tab))
  tab.addEventListener('keydown', (event) => {
    const tabs = [responseTab, requestTab, testsConsoleTab]
    const index = tabs.indexOf(tab)
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1 : -1
    if (next < 0) return
    event.preventDefault()
    selectResponseTab(tabs[next], true)
  })
}

function createCard(block: EditorState['requests'][number], index: number) {
  const container = document.createElement('article')
  container.className = 'request-card'
  container.tabIndex = 0
  const titleId = `request-title-${index}`
  container.setAttribute('aria-labelledby', titleId)
  const select = () => {
    const current = controller
    if (current && current.state.requests[index] === block) void current.select(index)
  }
  container.addEventListener('click', () => {
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    select()
  })
  container.addEventListener('keydown', (event) => {
    if (event.target === container && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      select()
    }
  })

  const header = document.createElement('div')
  header.className = 'card-header'
  const number = document.createElement('span')
  number.id = `request-outcome-${index}`
  number.className = 'request-number'
  container.setAttribute('aria-describedby', number.id)
  number.textContent = String(index + 1).padStart(2, '0')
  const method = document.createElement('span')
  method.className = 'method'
  method.dataset.method = block.request?.method ?? 'INVALID'
  method.textContent = block.request?.method ?? 'INVALID'
  const title = document.createElement('h3')
  title.id = titleId
  title.textContent = block.title

  const button = document.createElement('button')
  button.className = 'primary run-button'
  button.type = 'button'
  button.textContent = '▶ Run'
  button.setAttribute('aria-label', `Run ${block.title}, request ${index + 1}`)
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    const current = controller
    if (current && current.state.requests[index] === block) {
      resultTabs.run(index)
    }
  })
  header.append(number, method, title, button)

  const source = document.createElement('pre')
  source.tabIndex = 0
  source.setAttribute('aria-label', `Source of request ${index + 1}`)
  const fragment = document.createDocumentFragment()
  for (const token of requestTokens(block.source)) {
    if (token.kind === 'plain') {
      fragment.append(document.createTextNode(token.text))
    } else {
      const span = document.createElement('span')
      span.className = `request-token-${token.kind}`
      span.textContent = token.text
      fragment.append(span)
    }
  }
  source.replaceChildren(fragment)
  container.append(header, source)
  if (block.warning) {
    const warning = document.createElement('p')
    warning.className = 'card-warning'
    warning.textContent = block.warning
    container.append(warning)
  }
  if (block.error) {
    container.classList.add('invalid')
    const error = document.createElement('p')
    error.className = 'card-error'
    error.textContent = block.error
    container.append(error)
  }
  return { container, button, number }
}

function renderHistoryTokens(target: HTMLElement, tokens: ReturnType<typeof historyHeaderTokens>) {
  const fragment = document.createDocumentFragment()
  for (const token of tokens) {
    if (token.kind === 'plain') {
      fragment.append(document.createTextNode(token.text))
    } else {
      const span = document.createElement('span')
      span.className = `request-token-${token.kind}`
      span.textContent = token.text
      fragment.append(span)
    }
  }
  target.replaceChildren(fragment)
}

function historySummaryItem(className: string, text: string, tone?: string) {
  const item = document.createElement('span')
  item.className = className
  item.textContent = text
  if (tone) item.dataset.tone = tone
  return item
}

function clearHistoryDetail() {
  workspaceHistorySummary.replaceChildren()
  workspaceHistoryEnvironment.textContent = ''
  workspaceHistoryVariableInfo.textContent = ''
  workspaceHistoryRequestViewer.update(null)
  workspaceHistoryHeaders.replaceChildren()
  workspaceHistoryHeaders.hidden = true
  workspaceHistoryHeaders.tabIndex = -1
  workspaceHistoryHeadersEmpty.hidden = true
  workspaceHistoryBody.replaceChildren()
  workspaceHistoryBody.hidden = true
  workspaceHistoryBody.tabIndex = -1
  workspaceHistoryBodyEmpty.hidden = true
  workspaceHistoryTruncated.hidden = true
  workspaceHistoryHandlerStatus.textContent = ''
  workspaceHistoryTestsSection.hidden = true
  workspaceHistoryHandlerTests.replaceChildren()
  workspaceHistoryHandlerTests.hidden = true
  workspaceHistoryHandlerTests.tabIndex = -1
  workspaceHistoryLogsSection.hidden = true
  workspaceHistoryHandlerLogs.textContent = ''
  workspaceHistoryHandlerLogs.hidden = true
  workspaceHistoryHandlerLogs.tabIndex = -1
}

function render(state: EditorState) {
  responseAvailable = Boolean(state.result || state.running)
  const visibilityChanged = state.workspaceHistoryVisible !== previousWorkspaceHistoryVisible
  if (state.workspaceScopeKey !== previousWorkspaceScopeKey) {
    previousWorkspaceScopeKey = state.workspaceScopeKey
    executedRequestViewer.reset()
    workspaceHistoryRequestViewer.reset()
  }
  editorToolbar.hidden = state.workspaceHistoryVisible
  editorNormalView.hidden = state.workspaceHistoryVisible
  workspaceHistoryPanel.hidden = !state.workspaceHistoryVisible
  responseHeading.hidden = !responseAvailable
  responsePanel.hidden = !responseAvailable || resultTabs.selected !== 'response'
  requestPanel.hidden = !responseAvailable || resultTabs.selected !== 'request'
  testsConsolePanel.hidden = !responseAvailable || resultTabs.selected !== 'tests-console'
  workspaceHistoryToggle.hidden = state.workspaceHistoryVisible
  workspaceHistoryToggle.disabled = !state.ready
  if (visibilityChanged) {
    executedRequestViewer.reset()
    workspaceHistoryRequestViewer.reset()
    const historyFocusTarget = state.workspaceHistoryVisible ? workspaceHistoryClose : workspaceHistoryToggle
    historyFocusTarget.focus()
    previousWorkspaceHistoryVisible = state.workspaceHistoryVisible
  }
  clearHistory.disabled = !state.workspaceHistoryVisible || !state.workspaceHistoryEntries.length ||
    state.workspaceHistoryBusy || state.workspaceHistoryClearing || state.running
  const historyReady = state.workspaceHistoryReady && !state.workspaceHistoryBusy && !state.workspaceHistoryClearing
  const comparisonVisible = Boolean(state.historyComparison)
  workspaceHistoryContent.hidden = comparisonVisible
  openHistoryComparison.hidden = comparisonVisible || state.workspaceHistoryEntries.length < 2
  openHistoryComparison.disabled = !historyReady || state.workspaceHistoryDetail?.id !== state.workspaceHistorySelectedId
  renderHistoryComparison(state.historyComparison, state.workspaceHistoryEntries, historyReady)
  if (historyComparisonVisible && !comparisonVisible && state.workspaceHistoryVisible) {
    (openHistoryComparison.hidden || openHistoryComparison.disabled ? workspaceHistoryClose : openHistoryComparison).focus()
  }
  historyComparisonVisible = comparisonVisible
  const historyUnavailable = state.workspaceHistoryMessage.startsWith('History is unavailable') ||
    state.workspaceHistoryMessage.startsWith('Could not load history')
  workspaceHistoryCount.textContent = !state.workspaceHistoryReady ? 'Loading…'
    : historyUnavailable ? 'Unavailable'
    : `${state.workspaceHistoryEntries.length} ${state.workspaceHistoryEntries.length === 1 ? 'entry' : 'entries'}`
  workspaceHistoryStatus.textContent = state.workspaceHistoryMessage
  if (state.workspaceHistoryEntries !== previousWorkspaceHistoryEntries) {
    workspaceHistoryList.replaceChildren()
    historyButtons = state.workspaceHistoryEntries.map((entry) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'history-entry'
      button.setAttribute('role', 'listitem')
      button.setAttribute('aria-pressed', 'false')
      const line = document.createElement('span')
      line.className = 'history-entry-method'
      const method = document.createElement('span')
      method.textContent = entry.method
      const status = document.createElement('span')
      status.className = 'history-entry-status'
      status.textContent = `HTTP ${entry.status}${entry.truncated ? ' · Truncated' : ''}`
      status.dataset.tone = entry.status >= 200 && entry.status < 300 ? 'success'
        : entry.status >= 300 && entry.status < 400 ? 'warning' : 'error'
      line.append(method, status)
      const date = document.createElement('span')
      date.className = 'history-entry-date'
      date.textContent = new Date(entry.completedAt).toLocaleString()
      button.append(line, date)
      button.setAttribute('aria-label', `${entry.method}, HTTP ${entry.status}${entry.truncated ? ', truncated response' : ''}, ${date.textContent}`)
      button.addEventListener('click', () => { void controller?.selectWorkspaceHistory(entry.id) })
      workspaceHistoryList.append(button)
      return button
    })
    previousWorkspaceHistoryEntries = state.workspaceHistoryEntries
  }
  for (const [index, entry] of state.workspaceHistoryEntries.entries()) {
    historyButtons[index]?.setAttribute('aria-pressed', String(entry.id === state.workspaceHistorySelectedId))
  }
  const selectedDetail = state.workspaceHistoryDetail
  const saved = selectedDetail?.id === state.workspaceHistorySelectedId ? selectedDetail : null
  workspaceHistoryEmpty.hidden = Boolean(saved)
  workspaceHistoryCapture.hidden = !saved
  if (saved) {
    const request = saved.request
    workspaceHistorySummary.replaceChildren()
    const summaryItems = [
      historySummaryItem('history-response-status', `HTTP ${saved.response.status} ${saved.response.statusText}`,
        historyStatusTone(saved.response.status)),
      historySummaryItem('history-summary-meta', `${saved.response.durationMs} ms`),
      historySummaryItem('history-summary-meta', new Date(saved.completedAt).toLocaleString()),
      ...(saved.response.truncated ? [historySummaryItem('history-truncated-label', 'Truncated')] : [])
    ]
    summaryItems.forEach((item, index) => {
      if (index) workspaceHistorySummary.append(document.createTextNode(' · '))
      workspaceHistorySummary.append(item)
    })
    workspaceHistoryEnvironment.textContent = request.environment ? `Environment · ${request.environment}` : ''
    workspaceHistoryRequestViewer.update({
      identity: saved,
      text: requestText(request),
      ...(request.variables === undefined ? {} : { variables: request.variables })
    })
    const hasHeaders = saved.response.headers.length > 0
    workspaceHistoryHeadersEmpty.hidden = hasHeaders
    workspaceHistoryHeaders.hidden = !hasHeaders
    workspaceHistoryHeaders.tabIndex = hasHeaders ? 0 : -1
    if (hasHeaders) renderHistoryTokens(workspaceHistoryHeaders, historyHeaderTokens(saved.response.headers))
    else workspaceHistoryHeaders.replaceChildren()

    const responseBody = saved.response.body
    const hasBody = historyBodyAvailable(responseBody)
    workspaceHistoryBodyEmpty.hidden = hasBody
    workspaceHistoryBody.hidden = !hasBody
    workspaceHistoryBody.tabIndex = hasBody ? 0 : -1
    workspaceHistoryTruncated.hidden = !saved.response.truncated
    if (hasBody) {
      const tokens = historyBodyTokens(responseBody, saved.response.headers, saved.response.truncated)
      if (tokens) renderHistoryTokens(workspaceHistoryBody, tokens)
      else workspaceHistoryBody.textContent = responseBody
    } else {
      workspaceHistoryBody.replaceChildren()
    }

    const handlerDetail = historyHandlerDetail(saved.handlerOutput)
    workspaceHistoryHandlerStatus.textContent = handlerDetail.summary
    workspaceHistoryTestsSection.hidden = handlerDetail.tests.length === 0
    workspaceHistoryHandlerTests.hidden = handlerDetail.tests.length === 0
    workspaceHistoryHandlerTests.tabIndex = handlerDetail.tests.length ? 0 : -1
    const testRows = document.createDocumentFragment()
    for (const item of handlerDetail.tests) {
      const row = document.createElement('span')
      row.className = 'history-test-row'
      const status = document.createElement('span')
      status.className = 'history-test-status'
      status.dataset.status = item.status
      const icon = item.status === 'passed' ? '✓' : item.status === 'failed' ? '✕' : '—'
      status.textContent = `${icon} ${historyTestStatusLabel(item.status)}`
      row.append(status, document.createTextNode(` ${item.name}`))
      if (item.message) row.append(document.createTextNode(` — ${item.message}`))
      testRows.append(row)
    }
    workspaceHistoryHandlerTests.replaceChildren(testRows)
    workspaceHistoryLogsSection.hidden = handlerDetail.logs.length === 0
    workspaceHistoryHandlerLogs.hidden = handlerDetail.logs.length === 0
    workspaceHistoryHandlerLogs.tabIndex = handlerDetail.logs.length ? 0 : -1
    workspaceHistoryHandlerLogs.textContent = handlerDetail.logs.join('\n')
  } else {
    clearHistoryDetail()
    if (state.workspaceHistoryBusy && state.workspaceHistorySelectedId) {
      workspaceHistoryEmpty.textContent = 'Loading request…'
    } else {
      workspaceHistoryEmpty.textContent = state.workspaceHistoryEntries.length
        ? 'Select a history entry to view its request and response.'
        : 'No saved requests yet.'
    }
  }
  const missingEnvironment = state.environment && !state.environments.includes(state.environment) ? state.environment : ''
  const details = environmentDetails(state)
  renderEnvironmentSelector(state, details)
  reloadEnvironments.disabled = !state.ready || state.environmentBusy || state.environmentPreferenceBusy || state.historyBusy
  reloadEnvironments.title = 'Reload environments'
  environmentInfo.disabled = !state.ready || state.historyBusy
  environmentInfo.dataset.state = details.tone
  environmentLoadingIcon.hidden = details.tone !== 'loading'
  environmentWarningIcon.hidden = details.tone !== 'warning'
  environmentDetailsIcon.hidden = details.tone !== 'success'
  environmentInfoStatus.textContent = details.tone === 'loading' ? 'Checking…'
    : details.tone === 'warning' ? 'Setup warning' : ''
  environmentInfoStatus.hidden = details.tone === 'success'
  environmentInfo.setAttribute('aria-label', `${details.label}. Open environment details.`)
  environmentInfo.title = `${details.label} · Environment details`
  const detailsKey = JSON.stringify(details)
  if (detailsKey !== previousDetails) {
    environmentSummary.textContent = details.summary
    environmentDirective.textContent = details.directive
    environmentRoot.textContent = details.root
    environmentSelection.textContent = details.selection
    const list = (target: HTMLElement, items: string[]) => {
      target.replaceChildren(...items.map((text) => {
        const item = document.createElement('li')
        item.textContent = text
        return item
      }))
    }
    list(environmentDirectories, details.directories.length ? details.directories.map((path) => path === '.' ? '. (workspace root)' : path) : ['No directories have been searched.'])
    list(environmentFiles, details.files.length ? details.files.map((file) => `${file.path} — ${file.status}`) : ['No environment files found.'])
    list(environmentRules, details.rules)
    previousDetails = detailsKey
  }
  if (state.requests !== previousRequests) {
    requests.replaceChildren()
    cards = state.requests.map(createCard)
    for (const card of cards) requests.append(card.container)
    if (!state.requests.length) {
      const empty = document.createElement('p')
      empty.className = 'empty-state'
      empty.textContent = state.ready ? 'No requests found. Add a request in Source.' : 'Loading document…'
      requests.append(empty)
    }
    previousRequests = state.requests
  }
  requestCount.textContent = state.ready
    ? `${state.requests.length} ${state.requests.length === 1 ? 'request' : 'requests'}`
    : 'Loading…'
  for (const [index, card] of cards.entries()) {
    const block = state.requests[index]
    const ownsResponse = state.responseFor === index && !state.stale
    const selected = isCardSelected(state, index)
    card.container.classList.toggle('is-active', selected)
    if (selected) card.container.setAttribute('aria-current', 'true')
    else card.container.removeAttribute('aria-current')
    card.button.disabled = !state.ready || state.readOnly || state.running || !state.historyReady || state.historyBusy || state.environmentBusy ||
      state.environmentPreferenceBusy || state.environmentPreferenceError || Boolean(missingEnvironment) || !block.request
    card.button.textContent = state.running && ownsResponse ? 'Running…' : '▶ Run'
    card.button.title = block.error ?? (state.readOnly ? 'Execution is disabled for read-only documents.' : '')
    const entry = state.responses[index]
    const status = !entry ? 'Not run' : entry.status === null ? `Execution error · ${entry.code ?? 'unknown'}` : `HTTP ${entry.status}`
    card.number.dataset.outcome = outcome(entry)
    card.number.title = `${status}${entry?.stale ? ' · Previous environment or request values' : ''}`
    card.number.setAttribute('aria-label', `Request ${index + 1}: ${card.number.title}`)
  }
  const historyHintText = !state.historyReady ? 'Loading card responses…'
    : state.responseNoLog ? 'Card response only · excluded by @no-log'
    : 'Latest card response · session only'
  historyHint.textContent = historyHintText
  historyHint.hidden = !historyHintText
  historyStatus.textContent = state.historyMessage
  runHistoryStatus.textContent = state.runHistoryMessage
  responseTime.textContent = state.completedAt
    ? `${new Date(state.completedAt).toLocaleString()}${state.stale ? ' · Request changed, moved or removed — previous result' : ''}` : ''
  wrapLines.setAttribute('aria-pressed', String(state.wrapLines))
  wrapLines.title = state.wrapLines ? 'Disable line wrapping' : 'Enable line wrapping'
  body.classList.toggle('no-wrap', !state.wrapLines)
  const block = state.responseFor === null ? undefined : state.requests[state.responseFor]
  responseRequest.textContent = state.responseFor !== null
    ? `${String(state.responseFor + 1).padStart(2, '0')} · ${state.responseTitle || block?.title || 'Previous request'}`
    : 'No request sent'
  // Do not put resolved URLs (which may contain credentials in query strings) into tooltips.
  responseRequest.title = ''
  const preferenceIssue = state.environmentPreferenceError || missingEnvironment ? state.environmentPreferenceMessage : ''
  message.textContent = state.message || preferenceIssue || state.handlerMessage || state.globalsMessage
  message.classList.toggle('error', Boolean((state.message || preferenceIssue || state.handlerMessage || state.globalsMessage) && state.ready && !state.running))
  const result = state.result?.ok ? state.result : undefined
  responseContext.hidden = !state.result
  responseMemory.hidden = !historyHintText && !state.historyMessage
  responseTools.hidden = !result
  copy.disabled = !result || state.running || state.copyStatus === 'copying'
  const copyLabel = state.copyStatus === 'copying' ? 'Copying response…'
    : state.copyStatus === 'copied' ? 'Response copied'
    : state.copyStatus === 'error' ? 'Copy failed'
    : result?.truncated ? 'Copy response preview (truncated at 96 KiB)' : 'Copy response body'
  copy.setAttribute('aria-label', copyLabel)
  copy.title = copyLabel
  copyStatus.textContent = state.copyStatus === 'copied'
    ? result?.truncated ? 'Response preview copied.' : 'Response body copied.'
    : state.copyStatus === 'error' ? 'Could not copy. Select the response and copy it manually.' : ''
  copyStatus.classList.toggle('error', state.copyStatus === 'error')
  metadata.textContent = result ? `${result.status} ${result.statusText} · ${result.durationMs} ms`
    : state.running ? 'Sending…' : state.result ? 'Execution error' : 'Not sent'
  metadata.className = !result ? state.result ? 'error' : ''
    : result.status >= 200 && result.status < 300 ? 'success' : result.status >= 300 && result.status < 400 ? 'warning' : 'error'
  headersSection.hidden = !result
  headers.textContent = result?.headers.map(([key, value]) => `${key}: ${value}`).join('\n') ?? ''
  requestEnvironment.textContent = state.requestPreview ? `Environment · ${state.requestPreview.environment}` : ''
  executedRequestViewer.update(state.requestPreview ? {
    identity: state.requestPreview,
    text: state.requestPreview.text,
    ...(state.requestPreview.variables === undefined ? {} : { variables: state.requestPreview.variables })
  } : null, state.running ? 'Waiting for the executed request…'
    : state.result?.ok === false ? 'No request capture is available for this execution.'
      : state.result ? 'Request details are unavailable for this restored response. Run again to inspect the resolved request.'
        : 'Run a request to inspect its captured request.')
  const testsView = testsConsolePresentation(state.handlerOutput, state.handlerMessage)
  testsConsoleHistoryStatus.textContent = state.runHistoryMessage
  testsConsoleHistoryStatus.hidden = !state.runHistoryMessage
  testsConsolePanel.dataset.empty = String(testsView.isEmptyState)
  testsConsoleHeading.hidden = !testsView.showTestsSection
  testsConsoleStatus.textContent = testsView.status
  testsConsoleResults.replaceChildren()
  testsConsoleResults.hidden = !testsView.tests.length && !testsView.showTruncationNotice
  for (const item of testsView.tests) {
    const row = document.createElement('p')
    row.className = `handler-test ${item.status}`
    row.textContent = `${item.status === 'passed' ? '✓' : item.status === 'failed' ? '✕' : '—'} ${item.name}${item.message ? ` — ${item.message}` : ''}`
    testsConsoleResults.append(row)
  }
  testsConsoleTruncated.hidden = !testsView.showTruncationNotice
  if (testsView.showTruncationNotice) testsConsoleResults.append(testsConsoleTruncated)
  testsConsoleConsole.hidden = !testsView.showConsole
  testsConsoleConsole.classList.toggle('has-divider', testsView.showConsoleDivider)
  testsConsoleOutput.textContent = testsView.consoleOutput
  if (result && result !== previousResult) {
    const fragment = document.createDocumentFragment()
    for (const token of responseTokens(result.body, result.truncated)) {
      if (token.kind === 'plain') {
        fragment.append(document.createTextNode(token.text))
      } else {
        const span = document.createElement('span')
        span.className = `json-${token.kind}`
        span.textContent = token.text
        fragment.append(span)
      }
    }
    body.replaceChildren(fragment)
  } else if (!result) {
    body.textContent = state.running ? 'Waiting for the response…' : ''
  }
  previousResult = result
}

function closeEnvironmentDropdown() {
  environmentSelector.close()
  environmentSearchVisible = false
  if (controller) renderEnvironmentSelector(controller.state)
}

function focusEnvironmentTrigger() {
  if (!environmentTrigger.disabled) environmentTrigger.focus()
}

function setEnvironmentQuery(query: string, keepEmptySearchVisible = false) {
  environmentSearch.value = query
  environmentSelector.setQuery(query)
  environmentSearchVisible = Boolean(query) || keepEmptySearchVisible
  if (controller) renderEnvironmentSelector(controller.state)
  if (query || keepEmptySearchVisible) {
    environmentSearch.focus()
    activeEnvironmentButton(environmentSelector.activeOptionId)
  } else if (environmentSelector.activeOptionId !== null) {
    activeEnvironmentButton(environmentSelector.activeOptionId, true)
  } else if (!environmentInfo.disabled) {
    environmentInfo.focus()
  }
}

environmentNoEnvironment.addEventListener('pointermove', () => {
  if (environmentSelector.setActive('')) {
    activeEnvironmentButton('')
    if (controller) {
      const state = controller.state
      renderedEnvironmentState = JSON.stringify([
        environmentSelector.isOpen, environmentSelector.query, environmentSelector.activeOptionId,
        state.environmentBusy || state.environmentPreferenceBusy, state.environment
      ])
    }
  }
})
environmentNoEnvironment.addEventListener('click', () => chooseEnvironment(''))
environmentInfo.addEventListener('click', () => {
  const state = controller?.state
  if (!state?.ready || state.historyBusy || environmentInfo.disabled) return
  closeEnvironmentDropdown()
  if (!environmentDialog.open) environmentDialog.showModal()
})
environmentTrigger.addEventListener('click', () => {
  if (environmentSelector.isOpen) {
    closeEnvironmentDropdown()
    return
  }
  if (environmentSelector.open() && controller) {
    environmentSearchVisible = false
    renderEnvironmentSelector(controller.state)
    if (environmentSelector.activeOptionId !== null) {
      activeEnvironmentButton(environmentSelector.activeOptionId, true)
    } else if (!environmentInfo.disabled) {
      environmentInfo.focus()
    }
  }
})
environmentSearch.addEventListener('input', () => {
  setEnvironmentQuery(environmentSearch.value)
})
environmentSearchClear.addEventListener('click', () => {
  setEnvironmentQuery('', true)
})
environmentSearch.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const active = environmentSelector.moveActive(event.key === 'ArrowDown' ? 1 : -1)
    if (controller) renderEnvironmentSelector(controller.state)
    if (active !== null) activeEnvironmentButton(active, true)
  } else if (event.key === 'Enter' && !event.isComposing) {
    const selected = environmentSelector.confirm()
    if (selected !== null) {
      event.preventDefault()
      chooseEnvironment(selected)
    }
  }
})
environmentDropdown.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeEnvironmentDropdown()
    focusEnvironmentTrigger()
    return
  }
  if (!(event.target instanceof HTMLButtonElement) || !event.target.hasAttribute('data-environment-id')) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const active = environmentSelector.moveActive(event.key === 'ArrowDown' ? 1 : -1)
    if (active !== null) activeEnvironmentButton(active, true)
  } else if (event.key.length === 1 && event.key.trim() && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing) {
    event.preventDefault()
    setEnvironmentQuery(environmentSelector.query + event.key)
  }
})
environmentPicker.addEventListener('focusout', (event) => {
  if (event.relatedTarget instanceof Node && environmentPicker.contains(event.relatedTarget)) return
  if (!environmentSelector.isOpen) return
  environmentSelector.close()
  environmentSearchVisible = false
  if (controller) renderEnvironmentSelector(controller.state)
})
document.addEventListener('pointerdown', (event) => {
  if (!environmentSelector.isOpen || environmentPicker.contains(event.target as Node)) return
  environmentSelector.close()
  environmentSearchVisible = false
  if (controller) renderEnvironmentSelector(controller.state)
})
environmentDialog.addEventListener('click', (event) => {
  if (event.target !== environmentDialog) return
  const bounds = environmentDialog.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) environmentDialog.close()
})
environmentDialog.addEventListener('close', focusEnvironmentTrigger)

if (!orca.document) {
  message.textContent = 'Open a .http file in the HTTP Client editor.'
} else {
  controller = createController(
    orca.document,
    (source, signal, scope, environmentName, variables, preRequestContext) => orca.plugin.request('http.run', {
      source, ...(scope ? { scope } : {}), ...(environmentName ? { environment: environmentName } : {}),
      ...(variables ? { variables } : {}), ...(preRequestContext ? { preRequestContext } : {})
    }, { signal, timeoutMs: 25000 }),
    render,
    writeClipboard,
    createHistory(orca.plugin),
    createProjectEnvironments(orca),
    (input, signal) => orca.plugin.request('http.handler.run', input, { signal, timeoutMs: 5000 }),
    createProjectGlobals(orca.plugin),
    createEnvironmentPreferences(orca.plugin),
    createWorkspaceHistory(orca.plugin)
  )
  copy.addEventListener('click', () => { void controller?.copy() })
  wrapLines.addEventListener('click', () => controller?.toggleWrap())
  reloadEnvironments.addEventListener('click', () => {
    const state = controller?.state
    if (!state?.ready || state.environmentBusy || state.environmentPreferenceBusy || state.historyBusy) return
    closeEnvironmentDropdown()
    focusEnvironmentTrigger()
    void controller?.reloadEnvironments()
  })
  workspaceHistoryToggle.addEventListener('click', () => controller?.toggleWorkspaceHistory())
  workspaceHistoryClose.addEventListener('click', () => controller?.toggleWorkspaceHistory())
  openHistoryComparison.addEventListener('click', () => { void controller?.openHistoryComparison() })
  clearHistory.addEventListener('click', () => {
    if (!clearHistory.disabled && !clearHistoryDialog.open) clearHistoryDialog.showModal()
  })
  cancelClearHistory.addEventListener('click', () => clearHistoryDialog.close())
  confirmClearHistory.addEventListener('click', () => {
    clearHistoryDialog.close()
    void controller?.clearWorkspaceHistory()
  })
  window.addEventListener('pagehide', () => {
    controller?.dispose()
    renderHistoryComparison(null, [], false)
  }, { once: true })
}
