import type { HistoryDetail, HistoryEntry } from '../src/http-history'

export type ComparisonSide = 'baseline' | 'comparison'
export type ComparedResponse = Pick<HistoryDetail['response'], 'status' | 'statusText' | 'durationMs' | 'body' | 'truncated'> &
  Pick<HistoryDetail, 'completedAt'>
export type ComparedResponses = Record<ComparisonSide, ComparedResponse>
type ComparisonBodies = Record<ComparisonSide, string>
export type HistoryComparison = {
  baselineId: string
  comparisonId: string
  sameEndpointIds: string[]
  showAll: boolean
  matching: boolean
  result: ComparedResponses | null
  message: string
}

export function newHistoryComparison(baselineId: string): HistoryComparison {
  return { baselineId, comparisonId: '', sameEndpointIds: [], showAll: false, matching: false, result: null, message: '' }
}

export function entryPresent(entries: HistoryEntry[], id: string) {
  return entries.some((entry) => entry.id === id)
}

export function comparisonCandidates(entries: HistoryEntry[], comparison: HistoryComparison) {
  const allowed = new Set(comparison.sameEndpointIds)
  return entries.filter((entry) => entry.id !== comparison.baselineId && (comparison.showAll || allowed.has(entry.id)))
}

export function closestEarlierEntry(anchor: HistoryEntry, candidates: HistoryEntry[]) {
  return candidates.reduce<HistoryEntry | undefined>((latest, entry) =>
    entry.completedAt < anchor.completedAt && (!latest || entry.completedAt > latest.completedAt) ? entry : latest, undefined)
}

export function comparedResponse(detail: HistoryDetail): ComparedResponse {
  const { status, statusText, durationMs, body, truncated } = detail.response
  return { completedAt: detail.completedAt, status, statusText, durationMs, body, truncated }
}

type DiffRow = {
  baseline: number | null
  comparison: number | null
  unchanged: boolean
}

export const MAX_DIFF_LINES = 1200
export const MAX_DIFF_CELLS = 250_000
export const MAX_DIFF_LINE_LENGTH = 2000

type BodyDiff =
  | { kind: 'identical' | 'limited' }
  | { kind: 'lines'; baseline: string[]; comparison: string[]; rows: DiffRow[] }

function splitLines(body: string) {
  const lines: string[] = []
  for (const [line] of body.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!line) break
    if (lines.length === MAX_DIFF_LINES || line.length > MAX_DIFF_LINE_LENGTH) return null
    lines.push(line)
  }
  return lines
}

export function diffBodies(before: string, after: string): BodyDiff {
  if (before === after) return { kind: 'identical' }
  const baseline = splitLines(before)
  const comparison = splitLines(after)
  if (!baseline || !comparison) return { kind: 'limited' }

  let start = 0
  let endA = baseline.length
  let endB = comparison.length
  while (start < endA && start < endB && baseline[start] === comparison[start]) start++
  while (endA > start && endB > start && baseline[endA - 1] === comparison[endB - 1]) {
    endA--
    endB--
  }
  const height = endA - start
  const width = endB - start + 1
  if ((height + 1) * width > MAX_DIFF_CELLS) return { kind: 'limited' }

  // Limit the longest common subsequence table to the unmatched middle.
  // Intern lines so the inner loop compares numbers, not repeated long strings.
  const keys = new Map<string, number>()
  const intern = (line: string) => {
    const key = keys.get(line) ?? keys.size
    keys.set(line, key)
    return key
  }
  const left = baseline.slice(start, endA).map(intern)
  const right = comparison.slice(start, endB).map(intern)
  const scores = new Uint16Array((height + 1) * width)
  for (let a = height - 1; a >= 0; a--) {
    for (let b = right.length - 1; b >= 0; b--) {
      const cell = a * width + b
      scores[cell] = left[a] === right[b] ? 1 + scores[cell + width + 1]
        : Math.max(scores[cell + width], scores[cell + 1])
    }
  }

  const rows: DiffRow[] = []
  const match = (a: number, b: number) => rows.push({ baseline: a, comparison: b, unchanged: true })
  for (let line = 0; line < start; line++) match(line, line)
  let a = 0
  let b = 0
  let fromA = 0
  let fromB = 0
  const emitChanges = () => {
    while (fromA < a || fromB < b) {
      rows.push({
        baseline: fromA < a ? start + fromA++ : null,
        comparison: fromB < b ? start + fromB++ : null, unchanged: false
      })
    }
  }
  while (a < left.length && b < right.length) {
    const cell = a * width + b
    if (left[a] === right[b]) {
      emitChanges()
      match(start + a++, start + b++)
      fromA = a
      fromB = b
    } else if (scores[cell + width] >= scores[cell + 1]) a++
    else b++
  }
  a = left.length
  b = right.length
  emitChanges()
  for (let offset = 0; endA + offset < baseline.length; offset++) match(endA + offset, endB + offset)
  return { kind: 'lines', baseline, comparison, rows }
}

export function bodyComparisonNotice(kind: BodyDiff['kind'], baselineTruncated: boolean, comparisonTruncated: boolean) {
  const previewOnly = baselineTruncated || comparisonTruncated
  if (kind === 'identical') return previewOnly ? 'The available body text matches; full responses were not compared.' : 'Response bodies are identical.'
  if (kind === 'limited') return `These bodies exceed the line diff budget. ${previewOnly ? 'Available body text' : 'Body text'} is shown without a diff.`
  return `+ Added · − Removed · Unchanged lines are unmarked.${previewOnly ? ' Only the available body text is compared.' : ''}`
}

// Indentation can grow quadratically with nesting, even for a small capture.
const MAX_PRETTY_LENGTH = 192 * 1024

function prettyJson(body: string) {
  try { JSON.parse(body) } catch { return null }

  // Keep the original tokens: reserializing would lose duplicate keys, change
  // some key ordering, round large numbers and rewrite escape sequences.
  const parts: string[] = []
  let length = 0
  let depth = 0
  let previous = ''
  for (const [token] of body.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^ \t\r\n"{}\[\],:]+/gu)) {
    const opens = token === '{' || token === '['
    const closes = token === '}' || token === ']'
    const afterOpen = previous === '{' || previous === '['
    if (closes) depth--
    const newline = (closes && !afterOpen) || (!closes && (afterOpen || previous === ','))
    length += token.length + (newline ? 1 + depth * 2 : 0) + (token === ':' ? 1 : 0)
    if (length > MAX_PRETTY_LENGTH) return null
    if (newline) parts.push('\n', '  '.repeat(depth))
    parts.push(token)
    if (token === ':') parts.push(' ')
    if (opens) depth++
    previous = token
  }
  return parts.join('')
}

export function prettyJsonBodies(pair: ComparedResponses): ComparisonBodies | null {
  if (pair.baseline.truncated || pair.comparison.truncated) return null
  const baseline = prettyJson(pair.baseline.body)
  if (baseline === null) return null
  const comparison = prettyJson(pair.comparison.body)
  return comparison === null ? null : { baseline, comparison }
}

export function presentComparisonBodies(pair: ComparedResponses, formatted: ComparisonBodies | null) {
  const raw = { baseline: pair.baseline.body, comparison: pair.comparison.body }
  const bodies = formatted ?? raw
  const diff = diffBodies(bodies.baseline, bodies.comparison)
  let notice = bodyComparisonNotice(diff.kind, pair.baseline.truncated, pair.comparison.truncated)
  if (formatted && diff.kind === 'identical' && raw.baseline !== raw.comparison) notice = 'Only formatting differs.'
  if (formatted && diff.kind === 'limited') notice = 'These bodies exceed the line diff budget. Formatted JSON is shown without a diff.'
  return { bodies, diff, notice }
}

export function diffLinePresentation(line: string) {
  const ending = line.endsWith('\r\n') ? 'CRLF' : line.endsWith('\n') ? 'LF' : line.endsWith('\r') ? 'CR' : 'No EOL'
  const text = line.slice(0, line.length - (ending === 'CRLF' ? 2 : ending === 'No EOL' ? 0 : 1))
  let end = text.length
  while (text[end - 1] === ' ' || text[end - 1] === '\t') end--
  return { text, ending, trailing: end < text.length ? `${text.length - end} trailing whitespace` : '' }
}
