import { createHash } from 'node:crypto'
import type { StorageApi } from 'orca/host'
import type { EnvironmentScope } from './http/environments'
import type { HttpRequest } from './http/requests'
import {
  requestCaptureText, validRequestVariableMap, type RequestVariableMap
} from './http/request-variables'
import type { HttpResult } from './http/transport'
import { handlerOutputFits, type HandlerOutput } from './http/handler-contract'
import { validGlobalScope } from './http/global-contract'

export type HistoryRequest = HttpRequest & { environment?: string; variables?: RequestVariableMap }
export type HistoryResponse = Extract<HttpResult, { ok: true }>
export type HistoryEntry = {
  id: string
  completedAt: number
  method: string
  status: number
  truncated: boolean
}
export type HistoryDetail = {
  id: string
  completedAt: number
  request: HistoryRequest
  response: HistoryResponse
  handlerOutput?: HandlerOutput
}

type StoredEntry = HistoryDetail & { version: 1; scope: string }
type IndexedEntry = HistoryEntry & { bytes: number }
type WorkspaceIndex = { scope: string; updatedAt: number; entries: IndexedEntry[] }
type HistoryIndex = { version: 1; workspaces: WorkspaceIndex[] }
type Authorize = () => Promise<void>
type Storage = Pick<StorageApi, 'get' | 'set' | 'delete' | 'keys'>

export const HTTP_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const HTTP_HISTORY_CLEANUP_INTERVAL_MS = 60 * 60 * 1000
export const HTTP_HISTORY_MAX_PER_WORKSPACE = 50
export const HTTP_HISTORY_MAX_ENTRY_BYTES = 768 * 1024
export const HTTP_HISTORY_MAX_WORKSPACE_BYTES = 8 * 1024 * 1024
export const HTTP_HISTORY_MAX_GLOBAL_BYTES = 24 * 1024 * 1024
export const HTTP_HISTORY_MAX_WORKSPACES = 32
export const HTTP_HISTORY_MAX_ENTRIES = 1000
export const HTTP_HISTORY_MAX_INDEX_BYTES = 256 * 1024

const prefix = 'http-history.v1.'
const indexKey = prefix + 'index'
const entryPrefix = prefix + 'entry.'
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
const managedHeaders = new Set([
  'host', 'content-length', 'connection', 'transfer-encoding',
  'upgrade', 'expect', 'keep-alive', 'proxy-connection'
])
const encoder = new TextEncoder()
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))
const size = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength
const keysAre = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))

export type HistoryStoreErrorCode = 'unavailable' | 'scope_changed'
export class HistoryStoreError extends Error {
  constructor(readonly code: HistoryStoreErrorCode) {
    super(code === 'scope_changed' ? 'The active project changed.' : 'History storage is unavailable.')
  }
}

const failure = () => new HistoryStoreError('unavailable')
const changed = () => new HistoryStoreError('scope_changed')

function scopeHash(scope: EnvironmentScope): string {
  if (!validGlobalScope(scope)) throw failure()
  return createHash('sha256').update(JSON.stringify([scope.workspaceId, scope.rootKey])).digest('hex')
}

function entryKey(scope: string, id: string): string {
  return `${entryPrefix}${scope}.${id}`
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value)
}

function validHeaders(value: unknown, maxBytes: number): value is [string, string][] {
  return Array.isArray(value) && value.length <= 1024 &&
    value.every((pair) => Array.isArray(pair) && pair.length === 2 &&
      pair.every((item) => typeof item === 'string')) &&
    size(value) <= maxBytes
}

function cleanHeaders(headers: [string, string][]): [string, string][] {
  return headers.map(([name, value]) => [name, value])
}

function validRequest(value: unknown): value is HistoryRequest {
  if (!object(value)) return false
  const allowed = ['method', 'url', 'headers', 'body', 'environment', 'variables']
  if (Object.keys(value).some((key) => !allowed.includes(key)) ||
    !Object.hasOwn(value, 'method') || !Object.hasOwn(value, 'url') || !Object.hasOwn(value, 'headers')) return false
  if (typeof value.method !== 'string' || !methods.has(value.method) ||
    typeof value.url !== 'string' || value.url.length > 48 * 1024 || /[\x00-\x1f\x7f]/.test(value.url) ||
    !validHeaders(value.headers, 48 * 1024)) return false
  let url: URL
  try { url = new URL(value.url) } catch { return false }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
  if (value.body !== undefined && (typeof value.body !== 'string' || size(value.body) > 48 * 1024)) return false
  if ((value.method === 'GET' || value.method === 'HEAD') && typeof value.body === 'string' && value.body.trim()) return false
  if (value.environment !== undefined &&
    (typeof value.environment !== 'string' || value.environment.length > 128 || /[\x00-\x1f\x7f]/.test(value.environment))) return false
  for (const [name, content] of value.headers) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || managedHeaders.has(name.toLowerCase()) ||
      /[\x00-\x08\x0a-\x1f\x7f]/.test(content)) return false
  }
  const { variables: _variables, ...request } = value
  return size(request) <= 48 * 1024
}

function cleanRequest(value: HistoryRequest): HistoryRequest {
  const { method, url, headers, body, environment, variables } = value
  const request: HistoryRequest = {
    method, url, headers: cleanHeaders(headers),
    ...(body === undefined ? {} : { body }),
    ...(environment === undefined ? {} : { environment })
  }
  if (validRequestVariableMap(requestCaptureText(request), variables)) request.variables = variables
  return request
}

function validResponse(value: unknown): value is HistoryResponse {
  return object(value) && keysAre(value, ['ok', 'status', 'statusText', 'durationMs', 'headers', 'body', 'truncated']) &&
    value.ok === true && Number.isInteger(value.status) && Number(value.status) >= 100 && Number(value.status) <= 599 &&
    typeof value.statusText === 'string' && value.statusText.length <= 1024 &&
    typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) && value.durationMs >= 0 &&
    validHeaders(value.headers, 24 * 1024) &&
    typeof value.body === 'string' && encoder.encode(value.body).byteLength <= 96 * 1024 + 3 &&
    typeof value.truncated === 'boolean'
}

function validHandlerOutput(value: unknown): value is HandlerOutput {
  if (!object(value) || !keysAre(value, ['tests', 'logs', 'truncated', 'stopped']) || !handlerOutputFits(value)) return false
  return value.tests.every((item) => {
    const record = item as unknown as Record<string, unknown>
    return keysAre(record, item.message === undefined ? ['name', 'status'] : ['name', 'status', 'message'])
  })
}

function cleanHandlerOutput(output: HandlerOutput): HandlerOutput {
  return {
    tests: output.tests.map(({ name, status, message }) => ({
      name, status, ...(message === undefined ? {} : { message })
    })),
    logs: [...output.logs],
    truncated: output.truncated,
    stopped: output.stopped
  }
}

function validEntry(value: unknown, scope: string, id: string): value is StoredEntry {
  const required = ['version', 'scope', 'id', 'completedAt', 'request', 'response']
  return object(value) && (keysAre(value, required) || keysAre(value, [...required, 'handlerOutput'])) &&
    value.version === 1 && value.scope === scope && value.id === id &&
    Number.isSafeInteger(value.completedAt) && Number(value.completedAt) > 0 &&
    validRequest(value.request) && validResponse(value.response) &&
    (!Object.hasOwn(value, 'handlerOutput') || validHandlerOutput(value.handlerOutput))
}

function validMetadata(value: unknown): value is IndexedEntry {
  return object(value) && keysAre(value, ['id', 'completedAt', 'method', 'status', 'truncated', 'bytes']) &&
    validId(value.id) && Number.isSafeInteger(value.completedAt) && Number(value.completedAt) > 0 &&
    typeof value.method === 'string' && methods.has(value.method) &&
    Number.isInteger(value.status) && Number(value.status) >= 100 && Number(value.status) <= 599 &&
    typeof value.truncated === 'boolean' && Number.isSafeInteger(value.bytes) &&
    Number(value.bytes) > 0 && Number(value.bytes) <= HTTP_HISTORY_MAX_ENTRY_BYTES
}

function validIndex(value: unknown): value is HistoryIndex {
  if (!object(value) || !keysAre(value, ['version', 'workspaces']) || value.version !== 1 ||
    !Array.isArray(value.workspaces) || value.workspaces.length > HTTP_HISTORY_MAX_WORKSPACES) return false
  const scopes = new Set<string>()
  const ids = new Set<string>()
  let count = 0
  for (const workspace of value.workspaces) {
    if (!object(workspace) || !keysAre(workspace, ['scope', 'updatedAt', 'entries']) ||
      typeof workspace.scope !== 'string' || !/^[a-f0-9]{64}$/.test(workspace.scope) ||
      scopes.has(workspace.scope) || !Number.isSafeInteger(workspace.updatedAt) ||
      Number(workspace.updatedAt) <= 0 || !Array.isArray(workspace.entries) ||
      workspace.entries.length > HTTP_HISTORY_MAX_PER_WORKSPACE) return false
    scopes.add(workspace.scope)
    let workspaceBytes = 0
    for (const entry of workspace.entries) {
      if (!validMetadata(entry) || ids.has(entry.id)) return false
      ids.add(entry.id)
      count++
      workspaceBytes += entry.bytes
    }
    if (workspaceBytes > HTTP_HISTORY_MAX_WORKSPACE_BYTES) return false
  }
  return count <= HTTP_HISTORY_MAX_ENTRIES &&
    totalEntryBytes(value as HistoryIndex) + size(value) <= HTTP_HISTORY_MAX_GLOBAL_BYTES &&
    size(value) <= HTTP_HISTORY_MAX_INDEX_BYTES
}

function cleanMetadata(entry: IndexedEntry): IndexedEntry {
  return {
    id: entry.id, completedAt: entry.completedAt, method: entry.method,
    status: entry.status, truncated: entry.truncated, bytes: entry.bytes
  }
}

function cleanIndex(index: HistoryIndex): HistoryIndex {
  return {
    version: 1,
    workspaces: index.workspaces
      .filter((workspace) => workspace.entries.length > 0)
      .map((workspace) => ({
        scope: workspace.scope, updatedAt: workspace.updatedAt,
        entries: workspace.entries.map(cleanMetadata)
          .sort((a, b) => b.completedAt - a.completedAt || a.id.localeCompare(b.id))
      }))
      .sort((a, b) => a.scope.localeCompare(b.scope))
  }
}

function metadata(entry: StoredEntry): IndexedEntry {
  return {
    id: entry.id, completedAt: entry.completedAt, method: entry.request.method,
    status: entry.response.status, truncated: entry.response.truncated, bytes: size(entry)
  }
}

function expiredKeyList(index: HistoryIndex, now: number): string[] {
  const threshold = now - HTTP_HISTORY_RETENTION_MS
  return index.workspaces.flatMap((workspace) => workspace.entries
    .filter((entry) => entry.completedAt <= threshold)
    .map((entry) => entryKey(workspace.scope, entry.id)))
}

function pruneExpired(index: HistoryIndex, now: number): HistoryIndex {
  const threshold = now - HTTP_HISTORY_RETENTION_MS
  return cleanIndex({
    version: 1,
    workspaces: index.workspaces.map((workspace) => ({
      ...workspace,
      entries: workspace.entries.filter((entry) => entry.completedAt > threshold)
    }))
  })
}

function totalEntryBytes(index: HistoryIndex): number {
  return index.workspaces.reduce((total, workspace) =>
    total + workspace.entries.reduce((sum, entry) => sum + entry.bytes, 0), 0)
}

function fitIndex(index: HistoryIndex): boolean {
  const normalized = cleanIndex(index)
  return normalized.workspaces.length <= HTTP_HISTORY_MAX_WORKSPACES &&
    normalized.workspaces.reduce((count, workspace) => count + workspace.entries.length, 0) <= HTTP_HISTORY_MAX_ENTRIES &&
    size(normalized) <= HTTP_HISTORY_MAX_INDEX_BYTES &&
    totalEntryBytes(normalized) + size(normalized) <= HTTP_HISTORY_MAX_GLOBAL_BYTES &&
    normalized.workspaces.every((workspace) =>
      workspace.entries.length <= HTTP_HISTORY_MAX_PER_WORKSPACE &&
      workspace.entries.reduce((sum, entry) => sum + entry.bytes, 0) <= HTTP_HISTORY_MAX_WORKSPACE_BYTES)
}

function buildIndexForSave(
  base: HistoryIndex,
  scope: string,
  saved: IndexedEntry,
  now: number
): HistoryIndex | null {
  let workspaces = base.workspaces.map((workspace) => ({
    ...workspace, entries: workspace.entries.map(cleanMetadata)
  }))
  let workspace = workspaces.find((item) => item.scope === scope)
  if (!workspace) {
    workspace = { scope, updatedAt: now, entries: [] }
    workspaces.push(workspace)
  }
  workspace.updatedAt = now
  workspace.entries.push(cleanMetadata(saved))
  const removeEntry = (target: WorkspaceIndex, id: string) => {
    target.entries = target.entries.filter((entry) => entry.id !== id)
    workspaces = workspaces.filter((item) => item.entries.length > 0)
  }
  const removeOldest = (candidates: IndexedEntry[], exceptId: string) => {
    const oldest = candidates
      .filter((entry) => entry.id !== exceptId)
      .sort((a, b) => a.completedAt - b.completedAt || a.id.localeCompare(b.id))[0]
    if (!oldest) return false
    const owner = workspaces.find((item) => item.entries.some((entry) => entry.id === oldest.id))
    if (!owner) return false
    removeEntry(owner, oldest.id)
    return true
  }

  if (saved.bytes > HTTP_HISTORY_MAX_ENTRY_BYTES ||
    saved.bytes + size(cleanIndex({ version: 1, workspaces: [{ scope, updatedAt: now, entries: [saved] }] })) >
      HTTP_HISTORY_MAX_GLOBAL_BYTES ||
    saved.bytes > HTTP_HISTORY_MAX_WORKSPACE_BYTES) return null

  while (workspaces.length > HTTP_HISTORY_MAX_WORKSPACES) {
    const oldest = workspaces
      .filter((item) => item.scope !== scope)
      .sort((a, b) => a.updatedAt - b.updatedAt || a.scope.localeCompare(b.scope))[0]
    if (!oldest) return null
    workspaces = workspaces.filter((item) => item !== oldest)
  }

  let current = cleanIndex({ version: 1, workspaces })
  const workspaceBytes = (item: WorkspaceIndex) => item.entries.reduce((sum, entry) => sum + entry.bytes, 0)
  while (true) {
    const owner = current.workspaces.find((item) => item.scope === scope)
    if (!owner) return null
    if (owner.entries.length <= HTTP_HISTORY_MAX_PER_WORKSPACE &&
      workspaceBytes(owner) <= HTTP_HISTORY_MAX_WORKSPACE_BYTES) break
    if (!removeOldest(owner.entries, saved.id)) return null
    current = cleanIndex({ version: 1, workspaces })
  }

  while (!fitIndex(current)) {
    const all = current.workspaces.flatMap((item) => item.entries)
    if (!removeOldest(all, saved.id)) return null
    current = cleanIndex({ version: 1, workspaces })
  }
  return current
}

function buildIndexForUpdate(
  base: HistoryIndex,
  scope: string,
  saved: IndexedEntry,
  now: number
): HistoryIndex | null {
  if (saved.bytes > HTTP_HISTORY_MAX_ENTRY_BYTES) return null
  let workspaces = base.workspaces.map((workspace) => ({
    ...workspace, entries: workspace.entries.map(cleanMetadata)
  }))
  const workspace = workspaces.find((item) => item.scope === scope)
  const entryIndex = workspace?.entries.findIndex((entry) => entry.id === saved.id) ?? -1
  if (!workspace || entryIndex < 0) return null
  workspace.updatedAt = now
  workspace.entries[entryIndex] = cleanMetadata(saved)

  const removeOldest = (candidates: IndexedEntry[], exceptId: string) => {
    const oldest = candidates
      .filter((entry) => entry.id !== exceptId)
      .sort((a, b) => a.completedAt - b.completedAt || a.id.localeCompare(b.id))[0]
    if (!oldest) return false
    const owner = workspaces.find((item) => item.entries.some((entry) => entry.id === oldest.id))
    if (!owner) return false
    owner.entries = owner.entries.filter((entry) => entry.id !== oldest.id)
    workspaces = workspaces.filter((item) => item.entries.length > 0)
    return true
  }

  let current = cleanIndex({ version: 1, workspaces })
  while (true) {
    const owner = current.workspaces.find((item) => item.scope === scope)
    if (!owner) return null
    const bytes = owner.entries.reduce((sum, entry) => sum + entry.bytes, 0)
    if (bytes <= HTTP_HISTORY_MAX_WORKSPACE_BYTES) break
    if (!removeOldest(owner.entries, saved.id)) return null
    current = cleanIndex({ version: 1, workspaces })
  }
  while (!fitIndex(current)) {
    const all = current.workspaces.flatMap((item) => item.entries)
    if (!removeOldest(all, saved.id)) return null
    current = cleanIndex({ version: 1, workspaces })
  }
  return current
}

function entryKeys(index: HistoryIndex): string[] {
  return index.workspaces.flatMap((workspace) =>
    workspace.entries.map((entry) => entryKey(workspace.scope, entry.id)))
}

function indexContains(index: HistoryIndex, scope: string, id: string): boolean {
  return index.workspaces.some((workspace) =>
    workspace.scope === scope && workspace.entries.some((entry) => entry.id === id))
}

function removeFromIndex(index: HistoryIndex, scope: string, ids: Set<string>): HistoryIndex {
  return cleanIndex({
    version: 1,
    workspaces: index.workspaces.map((workspace) => workspace.scope !== scope ? workspace : ({
      ...workspace, entries: workspace.entries.filter((entry) => !ids.has(entry.id))
    }))
  })
}

export function createHttpHistoryStore(storage: Storage, now = Date.now) {
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(action: () => Promise<T>): Promise<T> => {
    const pending = queue.then(action).catch((error) => {
      if (error instanceof HistoryStoreError) throw error
      throw failure()
    })
    queue = pending.catch(() => {})
    return pending
  }
  const authorize = async (check: Authorize) => {
    try { await check() } catch { throw changed() }
  }
  const readIndex = async (): Promise<HistoryIndex> => {
    let value: unknown
    try { value = await storage.get(indexKey) } catch { throw failure() }
    if (value === null) return { version: 1, workspaces: [] }
    if (!validIndex(value)) throw failure()
    return cleanIndex(value)
  }
  const writeIndex = async (index: HistoryIndex) => {
    const normalized = cleanIndex(index)
    if (size(normalized) > HTTP_HISTORY_MAX_INDEX_BYTES) throw failure()
    try {
      if (normalized.workspaces.length) await storage.set(indexKey, normalized as never)
      else await storage.delete(indexKey)
    } catch { throw failure() }
  }
  const deleteBestEffort = async (keys: string[]): Promise<boolean> => {
    let ok = true
    for (const key of new Set(keys)) {
      try { await storage.delete(key) } catch { ok = false }
    }
    return ok
  }
  const expire = async (index: HistoryIndex) => {
    const expired = expiredKeyList(index, now())
    const pruned = pruneExpired(index, now())
    if (expired.length) await writeIndex(pruned)
    const removed = await deleteBestEffort(expired)
    return { index: pruned, removed }
  }
  const existingEntryKeys = async () => {
    try { return (await storage.keys()).filter((key) => key.startsWith(entryPrefix)) }
    catch { throw failure() }
  }
  const entryFor = async (scope: string, id: string, expectedBytes: number): Promise<StoredEntry | null> => {
    let value: unknown
    try { value = await storage.get(entryKey(scope, id)) } catch { throw failure() }
    if (value === null) return null
    if (!validEntry(value, scope, id) || size(value) !== expectedBytes || size(value) > HTTP_HISTORY_MAX_ENTRY_BYTES) {
      throw failure()
    }
    return {
      version: 1, id, scope, completedAt: value.completedAt,
      request: cleanRequest(value.request),
      response: {
        ok: true, status: value.response.status, statusText: value.response.statusText,
        durationMs: value.response.durationMs, headers: cleanHeaders(value.response.headers),
        body: value.response.body, truncated: value.response.truncated
      },
      ...(value.handlerOutput === undefined ? {} : { handlerOutput: cleanHandlerOutput(value.handlerOutput) })
    }
  }

  return {
    list(scope: EnvironmentScope, check: Authorize): Promise<HistoryEntry[]> {
      return serial(async () => {
        const hash = scopeHash(scope)
        await authorize(check)
        const { index } = await expire(await readIndex())
        await authorize(check)
        const workspace = index.workspaces.find((item) => item.scope === hash)
        return (workspace?.entries ?? [])
          .filter((entry) => entry.completedAt > now() - HTTP_HISTORY_RETENTION_MS)
          .map(({ bytes: _bytes, ...entry }) => ({ ...entry }))
          .sort((a, b) => b.completedAt - a.completedAt || a.id.localeCompare(b.id))
      })
    },
    get(scope: EnvironmentScope, id: string, check: Authorize): Promise<HistoryDetail | null> {
      return serial(async () => {
        const hash = scopeHash(scope)
        if (!validId(id)) throw failure()
        await authorize(check)
        const { index } = await expire(await readIndex())
        const meta = index.workspaces.find((item) => item.scope === hash)?.entries.find((entry) => entry.id === id)
        if (!meta || meta.completedAt <= now() - HTTP_HISTORY_RETENTION_MS) {
          await authorize(check)
          return null
        }
        const entry = await entryFor(hash, id, meta.bytes)
        await authorize(check)
        if (!entry) {
          const updated = removeFromIndex(index, hash, new Set([id]))
          await writeIndex(updated)
          await authorize(check)
          return null
        }
        return {
          id: entry.id, completedAt: entry.completedAt,
          request: entry.request, response: entry.response,
          ...(entry.handlerOutput === undefined ? {} : { handlerOutput: entry.handlerOutput })
        }
      })
    },
    sameEndpoint(scope: EnvironmentScope, id: string, check: Authorize, signal: AbortSignal): Promise<string[] | null> {
      return serial(async () => {
        const hash = scopeHash(scope)
        if (!validId(id)) throw failure()
        await authorize(check)
        // This lookup is read-only. Ignore expired metadata without pruning it.
        const index = await readIndex()
        await authorize(check)
        const entries = index.workspaces.find((item) => item.scope === hash)?.entries ?? []
        const unexpired = (entry: IndexedEntry) => entry.completedAt > now() - HTTP_HISTORY_RETENTION_MS
        const anchor = entries.find((entry) => entry.id === id && unexpired(entry))
        if (!anchor) return null
        const endpoint = async (meta: IndexedEntry) => {
          signal.throwIfAborted()
          const entry = await entryFor(hash, meta.id, meta.bytes)
          return entry ? { method: entry.request.method, url: entry.request.url } : null
        }
        const reference = await endpoint(anchor)
        const matches: IndexedEntry[] = []
        if (reference) {
          // Scan at most the indexed workspace quota, one stored record at a
          // time. Only opaque IDs leave the worker; no endpoint index is saved.
          for (const meta of entries) {
            if (meta.id === id || meta.method !== reference.method || !unexpired(meta)) continue
            const candidate = await endpoint(meta)
            if (candidate?.method === reference.method && candidate.url === reference.url) matches.push(meta)
          }
        }
        await authorize(check)
        signal.throwIfAborted()
        return reference && unexpired(anchor) ? matches.filter(unexpired).map((entry) => entry.id) : null
      })
    },
    add(
      scope: EnvironmentScope,
      id: string,
      input: { completedAt: number; request: HistoryRequest; response: HistoryResponse },
      check: Authorize
    ): Promise<boolean> {
      return serial(async () => {
        const hash = scopeHash(scope)
        if (!validId(id) || !object(input) || !Number.isSafeInteger(input.completedAt) || input.completedAt <= 0 ||
          !validRequest(input.request) || !validResponse(input.response)) throw failure()
        const entry: StoredEntry = {
          version: 1, id, scope: hash, completedAt: input.completedAt,
          request: cleanRequest(input.request),
          response: {
            ok: true, status: input.response.status, statusText: input.response.statusText,
            durationMs: input.response.durationMs, headers: cleanHeaders(input.response.headers),
            body: input.response.body, truncated: input.response.truncated
          }
        }
        const entryBytes = size(entry)
        if (entryBytes > HTTP_HISTORY_MAX_ENTRY_BYTES) return false

        await authorize(check)
        const { index: base } = await expire(await readIndex())
        await authorize(check)
        if (base.workspaces.some((workspace) => workspace.entries.some((entry) => entry.id === id))) throw failure()
        const savedMeta = metadata(entry)
        const next = buildIndexForSave(base, hash, savedMeta, input.completedAt)
        if (!next || !fitIndex(next)) return false
        const beforeKeys = new Set(entryKeys(base))
        const afterKeys = new Set(entryKeys(next))
        const evicted = [...beforeKeys].filter((key) => !afterKeys.has(key))
        const key = entryKey(hash, id)
        if (beforeKeys.has(key)) throw failure()

        try {
          await storage.set(key, entry as never)
        } catch { throw failure() }
        try {
          await authorize(check)
          await writeIndex(next)
          await authorize(check)
        } catch (error) {
          // The index is authoritative. Roll it back before removing the
          // unconfirmed entry so a late scope change cannot publish it.
          try {
            const current = await readIndex()
            if (indexContains(current, hash, id)) await writeIndex(base)
          } catch {}
          await deleteBestEffort([key])
          throw error
        }
        // These keys are no longer referenced by the authoritative index.
        // Cleanup is best effort; hourly maintenance retries orphan removal.
        void deleteBestEffort(evicted)
        return true
      })
    },
    saveHandlerOutput(
      scope: EnvironmentScope,
      id: string,
      output: HandlerOutput,
      check: Authorize
    ): Promise<boolean> {
      return serial(async () => {
        const hash = scopeHash(scope)
        if (!validId(id) || !validHandlerOutput(output)) throw failure()
        const cleanOutput = cleanHandlerOutput(output)
        await authorize(check)
        const { index: base } = await expire(await readIndex())
        await authorize(check)
        const meta = base.workspaces.find((workspace) => workspace.scope === hash)
          ?.entries.find((entry) => entry.id === id)
        if (!meta) return false
        const previous = await entryFor(hash, id, meta.bytes)
        await authorize(check)
        if (!previous) return false
        const entry: StoredEntry = { ...previous, handlerOutput: cleanOutput }
        const savedMeta = metadata(entry)
        const next = buildIndexForUpdate(base, hash, savedMeta, now())
        if (!next || !fitIndex(next)) return false
        const beforeKeys = new Set(entryKeys(base))
        const afterKeys = new Set(entryKeys(next))
        const evicted = [...beforeKeys].filter((key) => !afterKeys.has(key))
        const key = entryKey(hash, id)

        try {
          await storage.set(key, entry as never)
        } catch { throw failure() }
        try {
          await authorize(check)
          await writeIndex(next)
          await authorize(check)
        } catch (error) {
          // Restore the old capture if the updated detail was not confirmed.
          try {
            const current = await readIndex()
            if (indexContains(current, hash, id)) await writeIndex(base)
          } catch {}
          try { await storage.set(key, previous as never) } catch {}
          throw error
        }
        void deleteBestEffort(evicted)
        return true
      })
    },
    clear(scope: EnvironmentScope, check: Authorize): Promise<{ cleared: number; cleanupIncomplete: boolean }> {
      return serial(async () => {
        const hash = scopeHash(scope)
        await authorize(check)
        const { index } = await expire(await readIndex())
        await authorize(check)
        const workspace = index.workspaces.find((item) => item.scope === hash)
        if (!workspace) return { cleared: 0, cleanupIncomplete: false }
        const ids = new Set(workspace.entries.map((entry) => entry.id))
        const keys = workspace.entries.map((entry) => entryKey(hash, entry.id))
        const next = cleanIndex({
          version: 1, workspaces: index.workspaces.filter((item) => item.scope !== hash)
        })
        await authorize(check)
        await writeIndex(next)
        try { await authorize(check) } catch (error) {
          // No entry bodies have been deleted yet, so an unconfirmed Clear
          // can safely restore the index for its original workspace.
          try { await writeIndex(index) } catch {}
          throw error
        }
        const removed = await deleteBestEffort(keys)
        await authorize(check)
        return { cleared: ids.size, cleanupIncomplete: !removed }
      })
    },
    cleanup(): Promise<void> {
      return serial(async () => {
        const { index } = await expire(await readIndex())
        const retained = new Set(entryKeys(index))
        const orphans = (await existingEntryKeys()).filter((key) => !retained.has(key))
        if (!await deleteBestEffort(orphans)) throw failure()
      })
    }
  }
}
