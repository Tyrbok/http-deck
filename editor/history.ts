import type { PluginBridgeApi } from 'orca/host'
import type {} from '../src/protocol'
import type { ResponseInput, ResponseRecord, ResponseSnapshot } from '../src/responses'

export type ResponseHistory = {
  read(id: string | null): Promise<ResponseRecord>
  save(id: string | null, input: ResponseInput): Promise<ResponseRecord>
  clear(id: string | null): Promise<ResponseRecord>
  matches(source: string, hash: string): Promise<boolean>
  get(id: string | null, key: string): Promise<ResponseSnapshot | null>
  identify(sources: string[]): Promise<string[]>
}

export function createHistory(plugin: PluginBridgeApi): ResponseHistory {
  return {
    read: (id) => plugin.request('http.response.read', { id }),
    save: (id, response) => plugin.request('http.response.save', { id, response }),
    clear: (id) => plugin.request('http.response.clear', { id }),
    matches: (source, hash) => plugin.request('http.response.matches', { source, hash }),
    get: (id, key) => plugin.request('http.response.get', { id, key }),
    identify: (sources) => plugin.request('http.response.identify', { sources })
  }
}
