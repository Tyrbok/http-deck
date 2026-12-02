export type ResponseToken = {
  kind: 'plain' | 'key' | 'string' | 'number' | 'boolean' | 'null' | 'punctuation'
  text: string
}

export function responseTokens(body: string, truncated = false): ResponseToken[] {
  const suffix = truncated ? '\n\n[Preview truncated at 96 KiB]' : ''
  if (!body) return [{ kind: 'plain', text: '(Empty response body)' + suffix }]
  try {
    JSON.parse(body)
  } catch {
    return [{ kind: 'plain', text: body + suffix }]
  }

  // Keep scalar JSON and non-structural content as received. Objects and arrays
  // are formatted from their lexical tokens, avoiding JSON.stringify so duplicate
  // keys, escapes and numbers beyond JavaScript's safe integer range stay intact.
  const pattern = /("(?:\\.|[^"\\])*")(?=\s*:)|("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false)|(null)|([{}[\],:])/g
  const sourceTokens: ResponseToken[] = []
  for (const match of body.matchAll(pattern)) {
    const kind = match[1] ? 'key'
      : match[2] ? 'string'
      : match[3] ? 'number'
      : match[4] ? 'boolean'
      : match[5] ? 'null'
      : 'punctuation'
    sourceTokens.push({ kind, text: match[0] })
  }

  const trimmedBody = body.trim()
  const isContainer = trimmedBody.startsWith('{') || trimmedBody.startsWith('[')
  const tokens: ResponseToken[] = []
  if (!isContainer) {
    // Preserve whitespace around top-level scalar values; there is nothing to indent.
    const first = sourceTokens[0]
    if (first && body.indexOf(first.text) > 0) {
      tokens.push({ kind: 'plain', text: body.slice(0, body.indexOf(first.text)) })
    }
    tokens.push(...sourceTokens)
    const last = sourceTokens[sourceTokens.length - 1]
    const lastEnd = last ? body.lastIndexOf(last.text) + last.text.length : 0
    if (lastEnd < body.length) tokens.push({ kind: 'plain', text: body.slice(lastEnd) })
  } else {
    let indentation = 0
    for (let index = 0; index < sourceTokens.length; index++) {
      const token = sourceTokens[index]
      if (token.kind !== 'punctuation') {
        tokens.push(token)
        continue
      }

      if (token.text === '{' || token.text === '[') {
        const closing = token.text === '{' ? '}' : ']'
        if (sourceTokens[index + 1]?.text === closing) {
          tokens.push(token, sourceTokens[++index])
          continue
        }
        tokens.push(token)
        indentation++
        tokens.push({ kind: 'plain', text: `\n${'  '.repeat(Math.min(indentation, 32))}` })
      } else if (token.text === '}' || token.text === ']') {
        indentation--
        tokens.push({ kind: 'plain', text: `\n${'  '.repeat(Math.min(indentation, 32))}` }, token)
      } else if (token.text === ',') {
        tokens.push(token, { kind: 'plain', text: `\n${'  '.repeat(Math.min(indentation, 32))}` })
      } else if (token.text === ':') {
        tokens.push(token, { kind: 'plain', text: ' ' })
      } else {
        tokens.push(token)
      }
    }
  }
  if (suffix) tokens.push({ kind: 'plain', text: suffix })
  return tokens
}
