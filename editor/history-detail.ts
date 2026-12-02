import type { HandlerOutput } from '../src/http/handler-contract'
import type { HistoryResponse } from '../src/http-history'
import { jsonTokens, type RequestToken } from './request-highlight'

export const MAX_HISTORY_JSON_TOKENS = 4000

export function historyStatusTone(status: number): 'success' | 'warning' | 'error' {
  return status >= 200 && status < 300 ? 'success'
    : status >= 300 && status < 400 ? 'warning' : 'error'
}

export function historyHeaderTokens(headers: HistoryResponse['headers']): RequestToken[] {
  const tokens: RequestToken[] = []
  for (const [index, [name, value]] of headers.entries()) {
    if (index) tokens.push({ kind: 'plain', text: '\n' })
    tokens.push(
      { kind: 'header', text: name },
      { kind: 'header-separator', text: ':' },
      { kind: 'plain', text: ` ${value}` }
    )
  }
  return tokens
}

function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) return false
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase()
  const token = "[!#$%&'*+.^_`|~0-9a-z-]+"
  return new RegExp(`^${token}/(?:json|${token}\\+json)$`).test(mediaType)
}

export function historyBodyTokens(
  body: string,
  headers: HistoryResponse['headers'],
  truncated: boolean
): RequestToken[] | null {
  if (truncated) return null
  const contentType = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1]
  if (!isJsonContentType(contentType)) return null
  return jsonTokens(body, MAX_HISTORY_JSON_TOKENS)
}

export function historyBodyAvailable(body: string): boolean {
  return body.length > 0
}

export function historyHandlerSummary(output: HandlerOutput): string {
  const passed = output.tests.filter((item) => item.status === 'passed').length
  const failed = output.tests.filter((item) => item.status === 'failed').length
  const notRun = output.tests.filter((item) => item.status === 'not-run').length
  return [
    `${passed} passed`,
    `${failed} failed`,
    ...(notRun ? [`${notRun} not run`] : []),
    ...(output.stopped ? ['Handler stopped'] : []),
    ...(output.truncated ? ['Output truncated'] : [])
  ].join(' · ')
}

export function historyHandlerDetail(output?: HandlerOutput) {
  return {
    summary: output ? historyHandlerSummary(output) : 'No handler output was saved for this response.',
    tests: output?.tests ?? [],
    logs: output?.logs ?? []
  }
}

export function historyTestStatusLabel(status: HandlerOutput['tests'][number]['status']): string {
  return status === 'passed' ? 'Passed'
    : status === 'failed' ? 'Failed' : 'Not run'
}
