import { resolveRequestWithVariables, VARIABLE_NAME, type Variables } from './variables'
import { fileLocation } from './file-location'
import {
  requestCaptureText, validRequestVariableMap,
  type RequestVariableMap, type RequestVariableRange
} from './request-variables'

export const MAX_REQUEST_BYTES = 48 * 1024

export type HttpRequest = {
  method: string
  url: string
  headers: [string, string][]
  body?: string
}

export type RequestBlock = {
  title: string
  source: string
  line: number
  request?: HttpRequest
  error?: string
  warning?: string
  preparedSource?: string
  requestVariables?: RequestVariableMap
  noLog?: boolean
  responseHandler?: string
  preRequest?: { fileVariables: Variables; identitySource: string }
}

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
const managedHeaders = new Set([
  'host', 'content-length', 'connection', 'transfer-encoding',
  'upgrade', 'expect', 'keep-alive', 'proxy-connection'
])
const isComment = (line: string) => /^\s*(#|\/\/)/.test(line)
const cleanLine = (line: string) => line.replace(/\r$/, '')

// Only leading request comments count, never a body/header or response script.
export function hasNoLogDirective(source: string): boolean {
  for (const original of source.split('\n')) {
    const line = cleanLine(original)
    if (!line.trim()) continue
    if (!isComment(line)) break
    if (/^[ \t]*(?:#|\/\/)[ \t]*@no-log[ \t]*$/.test(line)) return true
  }
  return false
}

function responseHandlerMask(lines: string[]) {
  let active = false
  const ignored = lines.map((original) => {
    const line = cleanLine(original)
    if (!active) {
      const opening = /^[ \t]*>[ \t]*\{%/.exec(line)
      if (!opening) return false
      active = !/%}[ \t]*$/.test(line.slice(opening[0].length))
    } else if (/^[ \t]*%}[ \t]*$/.test(line)) {
      active = false
    }
    return true
  })
  return { ignored, unclosed: active }
}

export function withoutResponseHandlers(source: string) {
  const lines = source.split('\n')
  const { ignored, unclosed } = responseHandlerMask(lines)
  if (unclosed) throw new Error('Unclosed inline response handler. End the block with %}.')
  return lines.map((line, index) => ignored[index] ? '' : line + (index < lines.length - 1 ? '\n' : '')).join('')
}

function responseHandler(source: string): string | undefined {
  const lines = source.split('\n')
  const { ignored } = responseHandlerMask(lines)
  const scripts: string[] = []
  let active = false
  for (const [index, original] of lines.entries()) {
    if (!ignored[index]) continue
    const line = cleanLine(original)
    if (!active) {
      const opening = /^[ \t]*>[ \t]*\{%/.exec(line)!
      const rest = line.slice(opening[0].length)
      const closing = /%}[ \t]*$/.exec(rest)
      scripts.push(closing ? rest.slice(0, closing.index) : rest)
      active = !closing
    } else if (/^[ \t]*%}[ \t]*$/.test(line)) {
      scripts.push('')
      active = false
    } else scripts.push(line)
  }
  return scripts.length ? scripts.join('\n') : undefined
}

export type ExtractedPreRequest = { source: string; script?: string; error?: string }

function preRequestOpening(line: string) {
  return /^[ \t]*<[ \t]+\{%/.exec(line)
}

function inlineScriptMask(lines: string[]) {
  let active: 'pre-request' | 'response' | undefined
  const ignored = lines.map((original) => {
    const line = cleanLine(original)
    if (active) {
      if (/^[ \t]*%}[ \t]*$/.test(line)) active = undefined
      return true
    }
    const pre = preRequestOpening(line)
    if (pre) {
      active = /%}[ \t]*$/.test(line.slice(pre[0].length)) ? undefined : 'pre-request'
      return true
    }
    const post = /^[ \t]*>[ \t]*\{%/.exec(line)
    if (!post) return false
    active = /%}[ \t]*$/.test(line.slice(post[0].length)) ? undefined : 'response'
    return true
  })
  return ignored
}

/**
 * Removes the one allowed pre-request script from a request block. The worker
 * runs this same parser, so the editor cannot smuggle scripts in through a
 * variable expansion or by changing their position.
 */
export function extractPreRequest(source: string): ExtractedPreRequest {
  const lines = source.split('\n')
  const { ignored: responseLines } = responseHandlerMask(lines)
  const kept = [...lines]
  const script: string[] = []
  let active = false
  let requestStarted = false
  let seen = false
  let error: string | undefined

  for (let index = 0; index < lines.length; index++) {
    if (responseLines[index] && !active) continue
    const line = cleanLine(lines[index])
    if (active) {
      kept[index] = ''
      if (/^[ \t]*%}[ \t]*$/.test(line)) {
        script.push('')
        active = false
      } else {
        script.push(line)
      }
      continue
    }

    const opening = preRequestOpening(line)
    if (opening) {
      kept[index] = ''
      if (seen) error ??= 'Only one inline request script is allowed per request.'
      else if (requestStarted) error ??= 'Inline request scripts must appear before the HTTP request line.'
      seen = true
      const rest = line.slice(opening[0].length)
      const closing = /%}[ \t]*$/.exec(rest)
      if (closing) {
        script.push(rest.slice(0, closing.index))
      } else {
        script.push(rest)
        active = true
      }
      continue
    }
    if (responseLines[index]) continue
    if (!line.trim() || isComment(line)) continue
    requestStarted = true
  }

  if (active) error ??= 'Unclosed inline request script. End the block with %}.'
  return {
    source: kept.map((line, index) => line + (index < lines.length - 1 ? '\n' : '')).join(''),
    ...(seen ? { script: script.join('\n') } : {}),
    ...(error ? { error } : {})
  }
}

export function requestFits(source: string): boolean {
  // Count the JSON envelope too: escaping can make a short string much larger.
  return new TextEncoder().encode(JSON.stringify({ source })).byteLength <= MAX_REQUEST_BYTES
}

export function parseRequest(source: string, options: { allowVariableReferences?: boolean } = {}): HttpRequest {
  if (!requestFits(source)) throw new Error('This request exceeds the 48 KiB limit.')
  source = withoutResponseHandlers(source)
  if (!options.allowVariableReferences && (source.includes('{{') || source.includes('}}'))) {
    throw new Error('Resolve all variables before sending the request.')
  }
  if (options.allowVariableReferences &&
    source.replace(/\{\{\s*[A-Za-z_][A-Za-z0-9_.-]*\s*\}\}/g, '').match(/\{\{|}}/)) {
    throw new Error('Unsupported variable reference.')
  }
  if (/^\s*(?:@|###|<\s|>\s|>>)/m.test(source)) {
    throw new Error('Declare file variables before the first request or separator. Script execution, file directives and nested requests are not supported.')
  }
  const original = source.split('\n')
  const lines = original.map(cleanLine)
  let index = 0
  while (index < lines.length && (!lines[index].trim() || isComment(lines[index]))) index++
  const first = lines[index++] ?? ''
  const match = /^([A-Z]+)[ \t]+(.+?)(?:[ \t]+(HTTP\/\S+))?[ \t]*$/.exec(first)
  if (!match) {
    throw new Error('Expected an HTTP method followed by an absolute HTTP or HTTPS URL.')
  }
  const [, method, rawUrl, version] = match
  if (!methods.has(method)) {
    throw new Error(`Unsupported HTTP method: ${method}.`)
  }
  if (version && !/^HTTP\/1\.[01]$/.test(version)) {
    throw new Error('Only HTTP/1.0 and HTTP/1.1 request-line versions are supported.')
  }
  if (/[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new Error('The request URL contains control characters.')
  }
  // Encode URL spaces only; variable values in headers/bodies stay literal.
  // Do not encode the whole URL: delimiters and existing % escapes must survive.
  const url = rawUrl.replace(/ /g, '%20')
  if (url !== rawUrl && !requestFits(original.map((value, line) =>
    line === index - 1 ? value.replace(rawUrl, () => url) : value
  ).join('\n'))) throw new Error('This request exceeds the 48 KiB limit.')
  let target: URL
  try {
    target = new URL(url)
  } catch {
    throw new Error('The request URL is not valid.')
  }
  const authority = /^(?:https?):\/\/([^/?#]*)/i.exec(url)?.[1]
  if (options.allowVariableReferences && authority && (authority.includes('{{') || authority.includes('}}'))) {
    throw new Error('The request origin must resolve before the inline request script runs.')
  }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Use an HTTP or HTTPS URL without embedded credentials.')
  }

  const headers: [string, string][] = []
  let body: string | undefined
  for (; index < lines.length; index++) {
    const line = lines[index]
    if (!line.trim()) {
      body = original.slice(index + 1).join('\n')
      break
    }
    if (isComment(line)) continue
    const header = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*)$/.exec(line)
    if (!header || /[\x00-\x08\x0a-\x1f\x7f]/.test(header[2])) {
      throw new Error('Invalid header. Separate headers and the body with an empty line.')
    }
    if (managedHeaders.has(header[1].toLowerCase())) {
      throw new Error('Host, connection and content-length headers are managed by the HTTP transport.')
    }
    headers.push([header[1], header[2]])
  }
  if (method === 'GET' || method === 'HEAD') {
    if (body?.trim()) throw new Error('GET and HEAD request bodies are not supported.')
    body = undefined
  }
  return { method, url, headers, ...(body === undefined ? {} : { body }) }
}

function projectVariableRanges(
  source: string,
  request: HttpRequest,
  ranges: RequestVariableRange[]
): RequestVariableMap | undefined {
  const text = requestCaptureText(request)
  if (!ranges.length) return []

  const original = source.split('\n')
  const lines = original.map(cleanLine)
  const offsets: number[] = []
  let sourceOffset = 0
  for (const line of original) {
    offsets.push(sourceOffset)
    sourceOffset += line.length + 1
  }
  let requestLine = 0
  while (requestLine < lines.length && (!lines[requestLine].trim() || isComment(lines[requestLine]))) requestLine++
  const first = lines[requestLine] ?? ''
  const match = /^([A-Z]+)[ \t]+(.+?)(?:[ \t]+(HTTP\/\S+))?[ \t]*$/.exec(first)
  if (!match) return undefined
  const [, method, rawUrl] = match
  const rawUrlInLine = first.indexOf(rawUrl, method.length)
  if (rawUrlInLine < 0) return undefined
  const methodStart = offsets[requestLine]
  const methodEnd = methodStart + method.length
  const urlStart = offsets[requestLine] + rawUrlInLine
  const urlEnd = urlStart + rawUrl.length
  const canonicalUrlStart = method.length + 1

  const headers: Array<{
    sourceNameStart: number
    sourceNameEnd: number
    sourceValueStart: number
    sourceValueEnd: number
    canonicalStart: number
    name: string
    value: string
  }> = []
  let separator = -1
  let canonicalHeaderStart = method.length + 1 + request.url.length + 1
  for (let index = requestLine + 1; index < lines.length; index++) {
    const line = lines[index]
    if (!line.trim()) {
      separator = index
      break
    }
    if (isComment(line)) continue
    const header = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*)$/.exec(line)
    if (!header) return undefined
    const [, name, value] = header
    const colon = line.indexOf(':')
    const spacing = /^[ \t]*/.exec(line.slice(colon + 1))![0]
    headers.push({
      sourceNameStart: offsets[index],
      sourceNameEnd: offsets[index] + name.length,
      sourceValueStart: offsets[index] + colon + 1 + spacing.length,
      sourceValueEnd: offsets[index] + line.length,
      canonicalStart: canonicalHeaderStart,
      name,
      value
    })
    canonicalHeaderStart += name.length + 2 + value.length + 1
  }

  const bodySourceStart = separator < 0 ? undefined : offsets[separator + 1] ?? source.length
  const bodyCaptureStart = request.body === undefined ? undefined : text.length - request.body.length
  const mapped: RequestVariableMap = []
  for (const range of ranges) {
    const end = range.start + range.length
    if (range.start < 0 || range.length < 0 || end > source.length) return undefined
    let start: number | undefined
    let length = range.length
    if (range.start >= methodStart && end <= methodEnd) {
      start = range.start - methodStart
    } else if (range.start >= urlStart && end <= urlEnd) {
      const before = rawUrl.slice(0, range.start - urlStart)
      const within = rawUrl.slice(range.start - urlStart, end - urlStart)
      const spacesBefore = (before.match(/ /g) ?? []).length
      const spacesWithin = (within.match(/ /g) ?? []).length
      start = canonicalUrlStart + range.start - urlStart + spacesBefore * 2
      length += spacesWithin * 2
    } else {
      const header = headers.find((item) =>
        range.start >= item.sourceNameStart && end <= item.sourceNameEnd)
      if (header) {
        start = header.canonicalStart + range.start - header.sourceNameStart
      } else {
        const value = headers.find((item) =>
          range.start >= item.sourceValueStart && end <= item.sourceValueEnd)
        if (value) {
          start = value.canonicalStart + value.name.length + 2 + range.start - value.sourceValueStart
        } else if (bodySourceStart !== undefined && bodyCaptureStart !== undefined &&
          request.body !== undefined && range.start >= bodySourceStart && end <= source.length) {
          start = bodyCaptureStart + range.start - bodySourceStart
        }
      }
    }
    if (start === undefined) return undefined
    mapped.push({ name: range.name, start, length })
  }

  mapped.sort((left, right) => left.start - right.start)
  return validRequestVariableMap(text, mapped) ? mapped : undefined
}

export function parseRequestWithVariables(source: string, ranges: RequestVariableRange[]) {
  const request = parseRequest(source)
  return { request, variables: projectVariableRanges(source, request, ranges) }
}

export function parseRequests(
  text: string,
  environment: Variables = {},
  preRequestEnvironment: Variables = {},
  preRequestEnvironmentName = ''
): RequestBlock[] {
  const variables: Variables = { ...environment }
  const fileVariables: Variables = Object.create(null)
  const declared = new Set<string>()
  let declarationError = fileLocation(text).error ?? ''
  let preamble = true
  const original = text.split('\n')
  const ignored = inlineScriptMask(original)
  const lines = original.map((value, index) => {
    if (ignored[index]) return value
    if (!preamble) return value
    const line = cleanLine(value)
    if (!line.trim() || isComment(line) && !/^[ \t]*###/.test(line)) return value
    if (/^\s*@/.test(line)) {
      const match = /^\s*@([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*=[ \t]*(.*)$/.exec(line)
      if (!match || !VARIABLE_NAME.test(match[1]) || match[1].length > 128 || declared.has(match[1]) || declared.size >= 256) {
        declarationError = 'Invalid, duplicate or excessive file variable declaration. Use @name = value before the first request or separator.'
      } else {
        declared.add(match[1])
        Object.defineProperty(variables, match[1], { value: match[2], enumerable: true, configurable: true, writable: true })
        Object.defineProperty(fileVariables, match[1], { value: match[2], enumerable: true, configurable: true, writable: true })
      }
      // Keep line numbers but do not turn variable declarations into request cards.
      return ''
    }
    preamble = false
    return value
  })
  const blocks: RequestBlock[] = []
  let title = ''
  let line = 1
  let pending: string[] = []
  const flush = () => {
    if (pending.every((value) => !value.trim() || isComment(value))) return
    const source = pending.join('\n')
    const block: RequestBlock = { title: title || `Request ${blocks.length + 1}`, source, line }
    try {
      if (declarationError) throw new Error(declarationError)
      if (!requestFits(source)) throw new Error('This request exceeds the 48 KiB limit.')
      const extracted = extractPreRequest(source)
      if (extracted.error) throw new Error(extracted.error)
      const executable = withoutResponseHandlers(extracted.source)
      if (hasNoLogDirective(executable)) block.noLog = true
      if (extracted.script === undefined && executable.split('\n').every((value) => !value.trim() || isComment(value))) return
      const handler = responseHandler(extracted.source)
      if (handler !== undefined) block.responseHandler = handler
      if (extracted.script !== undefined) {
        const expanded = resolveRequestWithVariables(executable, variables, { allowUnresolved: true })
        const prepared = expanded.text
        if (/^[ \t]*[<>][ \t]*\{%/m.test(prepared)) {
          throw new Error('Variables cannot introduce inline scripts.')
        }
        block.request = parseRequest(prepared, { allowVariableReferences: true })
        block.preRequest = {
          fileVariables: { ...fileVariables },
          identitySource: JSON.stringify([source, prepared, preRequestEnvironmentName, preRequestEnvironment])
        }
        return blocks.push(block)
      }
      const expanded = resolveRequestWithVariables(executable, variables)
      const prepared = expanded.text
      if (/^[ \t]*[<>][ \t]*\{%/m.test(prepared)) {
        throw new Error('Variables cannot introduce inline scripts.')
      }
      const captured = parseRequestWithVariables(prepared, expanded.ranges)
      block.request = captured.request
      if (captured.variables) block.requestVariables = captured.variables
      if (prepared !== source) block.preparedSource = prepared
    } catch (error) {
      block.error = error instanceof Error ? error.message : 'Invalid request.'
    }
    blocks.push(block)
  }
  lines.forEach((value, index) => {
    const separator = ignored[index] ? null : /^[ \t]*###[ \t]*(.*)$/.exec(cleanLine(value))
    if (separator) {
      flush()
      title = separator[1].trim()
      line = index + 2
      pending = []
    } else {
      pending.push(value)
    }
  })
  flush()
  return blocks
}
