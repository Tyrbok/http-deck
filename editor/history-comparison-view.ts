import type { HistoryEntry } from '../src/http-history'
import { historyStatusTone } from './history-detail'
import {
  comparisonCandidates, diffLinePresentation, presentComparisonBodies, prettyJsonBodies,
  type ComparedResponses, type ComparisonSide, type HistoryComparison
} from './history-comparison'

const sides = ['baseline', 'comparison'] as const
const headings: Record<ComparisonSide, string> = { baseline: 'Current response', comparison: 'Compared response' }

function entryLabel(entry: HistoryEntry) {
  const date = new Date(entry.completedAt).toLocaleString()
  return `${entry.method} · HTTP ${entry.status}${entry.truncated ? ' · Truncated' : ''} · ${date}`
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const element = document.createElement(tag)
  element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function responseColumns(target: HTMLElement, pair: ComparedResponses, formatted: ReturnType<typeof prettyJsonBodies>) {
  const { bodies, diff, notice } = presentComparisonBodies(pair, formatted)
  target.replaceChildren(...sides.map((side) => {
    const response = pair[side]
    const body = bodies[side]
    const column = node('section', 'comparison-column')
    const header = node('div', 'comparison-column-heading')
    const info = node('p', 'comparison-response-meta')
    const status = node('strong', 'history-response-status', `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`)
    status.dataset.tone = historyStatusTone(response.status)
    info.append(status, node('span', 'history-summary-meta', `${response.durationMs} ms`))
    if (response.truncated) info.append(node('span', 'history-truncated-label', 'Truncated preview'))
    header.append(node('h3', '', headings[side]), info,
      node('p', 'comparison-response-date', new Date(response.completedAt).toLocaleString()))
    column.append(header)

    if (!body) column.append(node('p', 'comparison-empty', 'No response body.'))
    const lines = node('div', 'comparison-code')
    if (diff.kind === 'lines') {
      for (const row of diff.rows) {
        const index = row[side]
        if (index === null) {
          const gap = node('div', 'comparison-line comparison-gap')
          gap.setAttribute('aria-hidden', 'true')
          lines.append(gap)
          continue
        }
        const change = row.unchanged ? '' : side === 'baseline' ? 'removed' : 'added'
        const line = node('div', `comparison-line${change ? ` comparison-${change}` : ''}`)
        const sign = node('span', 'comparison-sign', change === 'removed' ? '−' : change ? '+' : '')
        if (change) {
          sign.setAttribute('role', 'img')
          sign.setAttribute('aria-label', change === 'removed' ? 'Removed' : 'Added')
        }
        const { text, ending, trailing } = diffLinePresentation(diff[side][index])
        line.append(node('span', 'comparison-number', String(index + 1)), sign, node('code', '', text))
        if (change) line.append(node('span', 'comparison-line-mark', trailing ? `${ending} · ${trailing}` : ending))
        lines.append(line)
      }
    } else if (body) {
      lines.classList.add('comparison-raw')
      lines.append(node('pre', '', body))
    }
    if (lines.childNodes.length) {
      if (body) {
        lines.tabIndex = 0
        lines.setAttribute('role', 'region')
        lines.setAttribute('aria-label', `${headings[side]} response body`)
      } else {
        lines.setAttribute('aria-hidden', 'true')
      }
      column.append(lines)
    }
    return column
  }))
  return notice
}

export function createHistoryComparisonView(elements: {
  panel: HTMLElement
  baseline: HTMLParagraphElement
  comparison: HTMLSelectElement
  filter: HTMLButtonElement
  filterScope: HTMLSpanElement
  exit: HTMLButtonElement
  notice: HTMLParagraphElement
  columns: HTMLDivElement
  format: HTMLFieldSetElement
  raw: HTMLInputElement
  pretty: HTMLInputElement
}, actions: { pick(id: string): void; setShowAll(showAll: boolean): void; exit(): void }) {
  const { panel, baseline, comparison, filter, filterScope, exit, notice, columns, format, raw, pretty } = elements
  let visible = false
  let optionKey = ''
  let result: ComparedResponses | null = null
  let formatted: ReturnType<typeof prettyJsonBodies> = null
  let resultNotice = ''
  const announce = (text: string) => {
    if (notice.textContent !== text) notice.textContent = text
  }
  const changeFormat = () => {
    if (!result || !formatted) return
    resultNotice = responseColumns(columns, result, pretty.checked ? formatted : null)
    announce(resultNotice)
  }

  comparison.addEventListener('change', () => actions.pick(comparison.value))
  filter.addEventListener('click', () => actions.setShowAll(filter.dataset.showAll !== 'true'))
  exit.addEventListener('click', actions.exit)
  raw.addEventListener('change', changeFormat)
  pretty.addEventListener('change', changeFormat)

  return function render(current: HistoryComparison | null, entries: HistoryEntry[], ready: boolean) {
    panel.hidden = !current
    const entering = Boolean(current) && !visible
    visible = Boolean(current)
    const anchor = current && entries.find((entry) => entry.id === current.baselineId)
    baseline.textContent = anchor ? entryLabel(anchor) : ''
    const candidates = current ? comparisonCandidates(entries, current) : []
    const placeholder = current?.matching ? 'Finding matching runs…' : 'Choose a saved response'
    const key = JSON.stringify([placeholder, candidates])
    if (optionKey !== key) {
      const empty = node('option', '', placeholder)
      empty.value = ''
      comparison.replaceChildren(empty, ...candidates.map((entry, index) => {
        const option = node('option', '', `${index + 1}. ${entryLabel(entry)}`)
        option.value = entry.id
        return option
      }))
      optionKey = key
    }
    comparison.value = current?.comparisonId ?? ''
    comparison.disabled = !current || !ready || current.matching || !candidates.length
    filter.disabled = !current || !ready
    filter.dataset.showAll = String(Boolean(current?.showAll))
    filter.textContent = current?.showAll ? 'Same endpoint' : 'Show all'
    filterScope.textContent = current?.showAll ? '· All workspace responses' : '· Same endpoint'
    const nextResult = current?.result ?? null
    if (result !== nextResult) {
      result = nextResult
      formatted = result ? prettyJsonBodies(result) : null
      if (!formatted && format.contains(document.activeElement)) (comparison.disabled ? exit : comparison).focus()
      format.hidden = !formatted
      raw.checked = true
      resultNotice = result ? responseColumns(columns, result, null) : ''
      if (!result) columns.replaceChildren()
    }
    if (!current) panel.scrollTop = 0
    const empty = current && ready && !current.matching ? !candidates.length
      ? current.showAll ? 'No other responses in this workspace.' : 'No other runs for this endpoint. Use Show all to compare with a different endpoint.'
      : !current.result ? current.showAll ? 'Choose any other saved response.' : 'Choose another run for this endpoint.' : '' : ''
    announce(current?.message || resultNotice || empty)
    if (entering) exit.focus()
  }
}
