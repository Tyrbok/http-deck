export type RequestToken = {
  kind: 'plain' | 'comment' | 'method' | 'url' | 'version' | 'header' | 'header-separator' |
    'variable' | 'json-key' | 'json-string' | 'json-number' | 'json-boolean' | 'json-null' | 'json-punctuation' |
    'script-delimiter' | 'script-comment' | 'script-keyword' | 'script-literal' | 'script-string' |
    'script-number' | 'script-function' | 'script-property' | 'script-identifier' | 'script-punctuation' | 'script-operator'
  text: string
}

const scriptKeywords = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'from', 'function',
  'if', 'import', 'in', 'instanceof', 'let', 'new', 'of', 'return', 'super', 'switch', 'this',
  'throw', 'try', 'typeof', 'var', 'void', 'while', 'yield'
])
const scriptLiterals = new Set(['false', 'Infinity', 'NaN', 'null', 'true', 'undefined'])

export function jsonTokens(source: string, maxColoredTokens = Infinity): RequestToken[] | null {
  try {
    JSON.parse(source)
  } catch {
    return null
  }

  const tokens: RequestToken[] = []
  const pattern = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\],:]/g
  let offset = 0
  let coloredTokens = 0
  for (const match of source.matchAll(pattern)) {
    const start = match.index!
    if (start > offset) tokens.push({ kind: 'plain', text: source.slice(offset, start) })
    const text = match[0]
    const kind = text.startsWith('"')
      ? /^\s*:/.test(source.slice(start + text.length)) ? 'json-key' : 'json-string'
      : /^[0-9-]/.test(text) ? 'json-number'
      : text === 'true' || text === 'false' ? 'json-boolean'
      : text === 'null' ? 'json-null'
      : 'json-punctuation'
    if (++coloredTokens > maxColoredTokens) return null
    tokens.push({ kind, text })
    offset = start + text.length
  }
  if (offset < source.length) tokens.push({ kind: 'plain', text: source.slice(offset) })
  return tokens
}

function scriptTokens(source: string): RequestToken[] {
  const tokens: RequestToken[] = []
  const pattern = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|0[xX][\da-fA-F](?:_?[\da-fA-F])*n?|0[bB][01](?:_?[01])*n?|0[oO][0-7](?:_?[0-7])*n?|\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?(?:[eE][+-]?\d(?:_?\d)*)?n?|[A-Za-z_$][\w$]*|===|!==|>>>?=?|<<=?|=>|\*\*=?|&&=?|\|\|=?|\?\?=?|==|!=|<=|>=|\+\+|--|[()[\]{}.,;]|[+\-*\/%&|^!~=<>?:]/g
  let offset = 0
  for (const match of source.matchAll(pattern)) {
    const start = match.index!
    if (start > offset) tokens.push({ kind: 'plain', text: source.slice(offset, start) })
    const text = match[0]
    let kind: RequestToken['kind']
    if (text.startsWith('//') || text.startsWith('/*')) {
      kind = 'script-comment'
    } else if (/^["'`]/.test(text)) {
      kind = 'script-string'
    } else if (/^(?:0[xX]|0[bB]|0[oO]|\d)/.test(text)) {
      kind = 'script-number'
    } else if (/^[A-Za-z_$]/.test(text)) {
      const before = source.slice(0, start).match(/\S\s*$/)?.[0].trimEnd()
      const after = source.slice(start + text.length).match(/^\s*(.)/)?.[1]
      kind = scriptKeywords.has(text) ? 'script-keyword'
        : scriptLiterals.has(text) ? 'script-literal'
        : before === '.' || after === ':' ? 'script-property'
        : after === '(' ? 'script-function' : 'script-identifier'
    } else {
      kind = /^[()[\]{}.,;]$/.test(text) ? 'script-punctuation' : 'script-operator'
    }
    tokens.push({ kind, text })
    offset = start + text.length
  }
  if (offset < source.length) tokens.push({ kind: 'plain', text: source.slice(offset) })
  return tokens
}

function appendInterpolations(tokens: RequestToken[], source: string, kind: RequestToken['kind'] = 'plain') {
  const pattern = /\{\{[^{}]*\}\}/g
  let offset = 0
  for (const match of source.matchAll(pattern)) {
    const start = match.index!
    if (start > offset) tokens.push({ kind, text: source.slice(offset, start) })
    tokens.push({ kind: 'variable', text: match[0] })
    offset = start + match[0].length
  }
  if (offset < source.length) tokens.push({ kind, text: source.slice(offset) })
}

function requestLineTokens(line: string): RequestToken[] {
  const tokens: RequestToken[] = []
  const match = /^(\s*)([A-Za-z]+)([ \t]+)(\S+)(.*)$/.exec(line)
  if (!match) {
    appendInterpolations(tokens, line)
    return tokens
  }

  const [, indentation, method, separator, url, rest] = match
  if (indentation) tokens.push({ kind: 'plain', text: indentation })
  tokens.push({ kind: 'method', text: method }, { kind: 'plain', text: separator })
  appendInterpolations(tokens, url, 'url')
  const version = /^([ \t]+)(HTTP\/\S+)([ \t]*)$/.exec(rest)
  if (version) {
    tokens.push({ kind: 'plain', text: version[1] }, { kind: 'version', text: version[2] })
    if (version[3]) tokens.push({ kind: 'plain', text: version[3] })
  } else {
    appendInterpolations(tokens, rest)
  }
  return tokens
}

function headerTokens(line: string): RequestToken[] {
  const tokens: RequestToken[] = []
  const match = /^(\s*)([!#$%&'*+.^_`|~0-9A-Za-z-]+)(:)([ \t]*)(.*)$/.exec(line)
  if (!match) {
    appendInterpolations(tokens, line)
    return tokens
  }
  const [, indentation, name, colon, spacing, value] = match
  if (indentation) tokens.push({ kind: 'plain', text: indentation })
  tokens.push({ kind: 'header', text: name }, { kind: 'header-separator', text: colon })
  if (spacing) tokens.push({ kind: 'plain', text: spacing })
  appendInterpolations(tokens, value)
  return tokens
}

function responseHandlerOpening(line: string) {
  return /^[ \t]*>[ \t]*\{%/.exec(line)
}

function preRequestOpening(line: string) {
  return /^[ \t]*<[ \t]+\{%/.exec(line)
}

function inlineScriptOpening(line: string) {
  return preRequestOpening(line) ?? responseHandlerOpening(line)
}

function firstRequestLine(lines: string[]) {
  let inScript = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (inScript) {
      if (/^[ \t]*%}[ \t]*$/.test(line)) inScript = false
      continue
    }
    const opening = inlineScriptOpening(line)
    if (opening) {
      inScript = !/%}[ \t]*$/.test(line.slice(opening[0].length))
      continue
    }
    if (line.trim() && !/^\s*(#|\/\/)/.test(line)) return index
  }
  return -1
}

function requestBodyStart(lines: string[], requestLine: number) {
  let inHandler = false
  for (let index = requestLine + 1; index < lines.length; index++) {
    const line = lines[index]
    if (!inHandler) {
      const opening = inlineScriptOpening(line)
      if (opening) {
        inHandler = !/%}[ \t]*$/.test(line.slice(opening[0].length))
        continue
      }
      if (!line.trim()) return index + 1
    } else if (/^[ \t]*%}[ \t]*$/.test(line)) {
      inHandler = false
    }
  }
  return -1
}

export function requestTokens(source: string): RequestToken[] {
  const lines = source.split('\n')
  const requestLine = firstRequestLine(lines)
  const bodyStart = requestLine < 0 ? -1 : requestBodyStart(lines, requestLine)
  let bodyEnd = lines.length
  if (bodyStart >= 0) {
    for (let index = bodyStart; index < lines.length; index++) {
      if (inlineScriptOpening(lines[index])) {
        bodyEnd = index
        break
      }
    }
  }
  const body = bodyStart < 0 ? '' : lines.slice(bodyStart, bodyEnd).join('\n') + (bodyEnd < lines.length && bodyEnd > bodyStart ? '\n' : '')
  const highlightedBody = bodyStart < 0 ? null : jsonTokens(body)
  const tokens: RequestToken[] = []
  let inHandler = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    let bodyIncludesFollowingNewline = false
    if (inHandler) {
      if (/^[ \t]*%}[ \t]*$/.test(line)) {
        const closing = /^([ \t]*)(%})([ \t]*)$/.exec(line)!
        if (closing[1]) tokens.push({ kind: 'plain', text: closing[1] })
        tokens.push({ kind: 'script-delimiter', text: closing[2] })
        if (closing[3]) tokens.push({ kind: 'plain', text: closing[3] })
        inHandler = false
      } else {
        tokens.push(...scriptTokens(line))
      }
    } else if (bodyStart >= 0 && index === bodyStart && bodyStart < bodyEnd) {
      tokens.push(...(highlightedBody ?? (() => {
        const result: RequestToken[] = []
        appendInterpolations(result, body)
        return result
      })()))
      bodyIncludesFollowingNewline = bodyEnd < lines.length && bodyEnd > bodyStart
      index = bodyEnd - 1
    } else if (inlineScriptOpening(line)) {
      const opening = inlineScriptOpening(line)!
      const indentation = line.slice(0, opening[0].search(/[<>]/))
      if (indentation) tokens.push({ kind: 'plain', text: indentation })
      tokens.push({ kind: 'script-delimiter', text: opening[0].slice(indentation.length) })
      const rest = line.slice(opening[0].length)
      const closing = /%}[ \t]*$/.exec(rest)
      const code = closing ? rest.slice(0, closing.index) : rest
      tokens.push(...scriptTokens(code))
      if (closing) {
        tokens.push({ kind: 'script-delimiter', text: '%}' })
        const trailing = rest.slice(closing.index + 2)
        if (trailing) tokens.push({ kind: 'plain', text: trailing })
      } else {
        inHandler = true
      }
    } else if (bodyStart >= 0 && index >= bodyStart && index < bodyEnd) {
      appendInterpolations(tokens, line)
    } else if (/^\s*(#|\/\/)/.test(line)) {
      tokens.push({ kind: 'comment', text: line })
    } else if (index === requestLine) {
      tokens.push(...requestLineTokens(line))
    } else if (requestLine >= 0 && index > requestLine) {
      tokens.push(...headerTokens(line))
    } else {
      appendInterpolations(tokens, line)
    }

    if (index < lines.length - 1 && !bodyIncludesFollowingNewline) tokens.push({ kind: 'plain', text: '\n' })
  }
  return tokens
}
