import { validHttpFilePath } from './project-path'

export type FileLocation = { filePath: string | null; error?: string }

// Temporary, explicit location only. Never a document identity or a template.
// Read just the preamble, not request bodies, headers or response handlers.
export function fileLocation(source: string): FileLocation {
  let filePath: string | null = null
  for (const original of source.replace(/^\uFEFF/, '').split('\n')) {
    const line = original.replace(/\r$/, '')
    if (!line.trim() || /^[ \t]*@[A-Za-z_][A-Za-z0-9_.-]*[ \t]*=/.test(line)) continue
    if (/^[ \t]*###/.test(line) || !/^[ \t]*(?:#|\/\/)/.test(line)) break
    if (!/^[ \t]*(?:#|\/\/)[ \t]*@http-file\b/.test(line)) continue
    const match = /^[ \t]*(?:#|\/\/)[ \t]*@http-file[ \t]+(.+?)[ \t]*$/.exec(line)
    if (filePath !== null || !match || !validHttpFilePath(match[1])) {
      return { filePath: null, error: 'Use one # @http-file path/to/requests.http directive in the preamble, with a literal project-relative path.' }
    }
    filePath = match[1]
  }
  return { filePath }
}
