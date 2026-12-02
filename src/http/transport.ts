import { parseRequest, type HttpRequest } from './requests'

export const REQUEST_TIMEOUT_MS = 20000
export const MAX_RESPONSE_BYTES = 96 * 1024
const MAX_HEADER_BYTES = 24 * 1024

export type HttpResult =
  | {
      ok: true
      status: number
      statusText: string
      durationMs: number
      headers: [string, string][]
      body: string
      truncated: boolean
    }
  | { ok: false; code: 'invalid_request' | 'network_error' | 'timeout' | 'cancelled'; message: string }

export async function executeRequest(
  source: string,
  signal?: AbortSignal,
  options: { timeoutMs?: number; fetch?: typeof fetch } = {}
): Promise<HttpResult> {
  let request: HttpRequest
  try {
    request = parseRequest(source)
  } catch (error) {
    return { ok: false, code: 'invalid_request', message: error instanceof Error ? error.message : 'Invalid request.' }
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs ?? REQUEST_TIMEOUT_MS)
  const started = performance.now()
  try {
    controller.signal.throwIfAborted()
    const response = await (options.fetch ?? fetch)(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
      signal: controller.signal,
      redirect: 'manual',
      credentials: 'omit'
    })
    const headers: [string, string][] = []
    response.headers.forEach((value, name) => headers.push([name, value]))
    if (new TextEncoder().encode(JSON.stringify(headers)).byteLength > MAX_HEADER_BYTES) {
      await response.body?.cancel()
      return { ok: false, code: 'network_error', message: 'Response headers exceed the 24 KiB limit.' }
    }
    const reader = response.body?.getReader()
    const decoder = new TextDecoder()
    let body = ''
    let bytes = 0
    let truncated = false
    if (reader) {
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          const remaining = MAX_RESPONSE_BYTES - bytes
          body += decoder.decode(chunk.value.subarray(0, remaining), { stream: true })
          bytes += Math.min(remaining, chunk.value.byteLength)
          if (chunk.value.byteLength > remaining) {
            truncated = true
            await reader.cancel()
            break
          }
        }
        if (!truncated) body += decoder.decode()
      } finally {
        reader.releaseLock()
      }
    }
    controller.signal.throwIfAborted()
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      durationMs: Math.round(performance.now() - started),
      headers,
      body,
      truncated
    }
  } catch {
    if (timedOut) return { ok: false, code: 'timeout', message: 'The request exceeded the time limit.' }
    if (controller.signal.aborted) return { ok: false, code: 'cancelled', message: 'Request cancelled.' }
    // Transport errors may contain credentials or URLs: do not echo or log them.
    return { ok: false, code: 'network_error', message: 'Could not complete the HTTP request. Check the connection, URL and TLS certificate.' }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}
