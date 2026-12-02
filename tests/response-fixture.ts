import type { JsonValue } from 'orca/host'
import type { ResponseInput } from '../src/responses'

export function memoryStorage() {
  const values = new Map<string, JsonValue>()
  const writes: string[] = []
  return {
    values, writes,
    async get(key: string) { return values.get(key) ?? null },
    async set(key: string, value: JsonValue) { writes.push(key); values.set(key, structuredClone(value)) },
    async delete(key: string) { values.delete(key) },
    async keys() { return [...values.keys()] }
  }
}

export const response: ResponseInput = {
  index: 0, title: 'Users', source: 'GET https://example.com\nAuthorization: Bearer request-secret',
  result: { ok: true, status: 500, statusText: 'Server Error', durationMs: 2, headers: [['x-test', 'value']], body: '{"value":"response"}', truncated: false }
}
