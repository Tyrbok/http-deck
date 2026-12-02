export type Variables = Record<string, string>
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/
const MAX_EXPANSION = 48 * 1024

function createVariableExpander(variables: Variables, allowUnresolved = false) {
  const resolved = new Map<string, string>()
  const active = new Set<string>()
  let substitutions = 0

  const expand = (text: string, ranges?: { name: string; start: number; length: number }[]): string => {
    let length = text.length
    let delta = 0
    const result = text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g, (reference, name: string, index: number) => {
      if (++substitutions > 4096) throw new Error('Too many variable references.')
      if (allowUnresolved && !Object.prototype.hasOwnProperty.call(variables, name)) return reference
      const value = resolve(name)
      if (ranges) ranges.push({ name, start: index + delta, length: value.length })
      length += value.length - reference.length
      delta += value.length - reference.length
      if (length > MAX_EXPANSION) throw new Error('Variable expansion exceeds the request limit.')
      return value
    })
    const unsupported = result.replace(/\{\{\s*[A-Za-z_][A-Za-z0-9_.-]*\s*\}\}/g, '')
    if (unsupported.includes('{{') || unsupported.includes('}}')) {
      throw new Error('Unsupported variable reference.')
    }
    return result
  }
  const resolve = (name: string): string => {
    if (resolved.has(name)) return resolved.get(name)!
    if (!Object.prototype.hasOwnProperty.call(variables, name)) throw new Error(`Unresolved variable: ${name}. Select an environment or use Reload.`)
    if (active.has(name)) throw new Error('Cyclic variable reference.')
    if (active.size >= 32) throw new Error('Variable references are nested too deeply.')
    if (typeof variables[name] !== 'string' || variables[name].length > MAX_EXPANSION) throw new Error('Invalid or oversized variable value.')
    active.add(name)
    try {
      const value = expand(variables[name])
      resolved.set(name, value)
      return value
    } finally {
      active.delete(name)
    }
  }
  return { expand }
}

export function variableResolver(variables: Variables, options: { allowUnresolved?: boolean } = {}) {
  return createVariableExpander(variables, options.allowUnresolved).expand
}

function resolveRequestWithRanges(
  source: string,
  variables: Variables,
  captureRanges = true,
  allowUnresolved = false
) {
  const { expand } = createVariableExpander(variables, allowUnresolved)
  let started = false
  let body = false
  let offset = 0
  const ranges: { name: string; start: number; length: number }[] = []
  const text = source.split('\n').map((line, index, lines) => {
    const lineRanges = captureRanges ? [] as { name: string; start: number; length: number }[] : undefined
    let resolved = line
    if (!started && (!line.trim() || /^\s*(#|\/\/)/.test(line))) {
      offset += line.length + (index < lines.length - 1 ? 1 : 0)
      return line
    }
    if (started && !line.trim()) body = true
    started = true
    // Header comments remain literal; the body is always treated as data.
    const ending = line.endsWith('\r') ? '\r' : ''
    if (!(!body && /^\s*(#|\/\/)/.test(line))) {
      const expanded = expand(ending ? line.slice(0, -1) : line, lineRanges)
      if (!body && /[\r\n]/.test(expanded)) {
        throw new Error('Variables cannot insert line breaks into URLs or headers.')
      }
      resolved = expanded + ending
    }
    if (lineRanges) for (const range of lineRanges) ranges.push({ ...range, start: range.start + offset })
    offset += resolved.length + (index < lines.length - 1 ? 1 : 0)
    return resolved
  }).join('\n')
  return { text, ranges }
}

export function resolveRequestWithVariables(
  source: string,
  variables: Variables,
  options: { allowUnresolved?: boolean } = {}
) {
  return resolveRequestWithRanges(source, variables, true, options.allowUnresolved)
}

export function resolveRequest(source: string, variables: Variables): string {
  return resolveRequestWithRanges(source, variables, false).text
}
