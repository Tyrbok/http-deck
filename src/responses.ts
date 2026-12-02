import { createHash } from 'node:crypto'
import type { StorageApi } from 'orca/host'
import { validResponseId } from './response-key'
import type { HttpResult } from './http/transport'
import { hasNoLogDirective } from './http/requests'

export type ResponseSnapshot = {
  index: number
  title: string
  requestHash: string
  cardHash?: string
  completedAt: number
  result: HttpResult
  noLog?: true
}
export type ResponseEntry = Omit<ResponseSnapshot, 'result'> & { status: number | null; code?: string }
export type ResponseRecord = {
  snapshot: ResponseSnapshot | null
  entries: ResponseEntry[]
  storageError?: boolean
}
export type ResponseInput = {
  index: number; title: string; source: string; cardSource?: string; activeCards?: string[]; result: HttpResult
}

const prefix = 'responses.v1.'
const maxEntries = 32
export const MAX_SAVED_RESPONSES = 64
export const MAX_SAVED_BYTES = 768 * 1024
export const RESPONSE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const RESPONSE_CLEANUP_INTERVAL_MS = 60 * 60 * 1000
type CachedSnapshot = ResponseSnapshot & { transient?: true }
type CachedRecord = { snapshots: CachedSnapshot[]; storageError?: boolean }
const fingerprint = (source: string) => createHash('sha256').update(source).digest('hex')
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
const validCardSource = (value: unknown): value is string => typeof value === 'string' && bytes(value) <= 512 * 1024
const responseKey = (saved: ResponseSnapshot) => saved.cardHash ?? `legacy:${saved.index}`
const publicSnapshot = (saved: CachedSnapshot): ResponseSnapshot => ({
  ...cleanSnapshot(saved), ...(saved.transient ? { noLog: true } : {})
})
const view = (record: CachedRecord): ResponseRecord => ({
  snapshot: record.snapshots.length ? publicSnapshot(record.snapshots[record.snapshots.length - 1]) : null,
  entries: record.snapshots.map((snapshot) => {
    const { result, ...saved } = publicSnapshot(snapshot)
    return { ...saved, status: result.ok ? result.status : null, ...(!result.ok ? { code: result.code } : {}) }
  }),
  ...(record.storageError ? { storageError: true } : {})
})
const failure = () => new Error('Response storage is unavailable.')
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

function validResult(value: unknown): value is HttpResult {
  if (!object(value)) return false
  if (value.ok === false) {
    return typeof value.code === 'string' && ['invalid_request', 'network_error', 'timeout', 'cancelled'].includes(value.code) &&
      typeof value.message === 'string' && value.message.length <= 2048
  }
  return value.ok === true && Number.isInteger(value.status) && Number(value.status) >= 100 && Number(value.status) <= 599 &&
    typeof value.statusText === 'string' && value.statusText.length <= 1024 &&
    typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) && value.durationMs >= 0 &&
    typeof value.body === 'string' && new TextEncoder().encode(value.body).length <= 96 * 1024 + 3 &&
    typeof value.truncated === 'boolean' && Array.isArray(value.headers) &&
    value.headers.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((item) => typeof item === 'string')) &&
    new TextEncoder().encode(JSON.stringify(value.headers)).length <= 24 * 1024
}

function validSnapshot(value: unknown): value is ResponseSnapshot {
  return object(value) && Number.isSafeInteger(value.index) && Number(value.index) >= 0 &&
    typeof value.title === 'string' && value.title.length <= 512 &&
    typeof value.requestHash === 'string' && /^[a-f0-9]{64}$/.test(value.requestHash) &&
    (value.cardHash === undefined || typeof value.cardHash === 'string' && /^[a-f0-9]{64}$/.test(value.cardHash)) &&
    typeof value.completedAt === 'number' && Number.isSafeInteger(value.completedAt) && value.completedAt > 0 &&
    validResult(value.result)
}

function cleanResult(result: HttpResult): HttpResult {
  return result.ok
    ? {
        ok: true, status: result.status, statusText: result.statusText, durationMs: result.durationMs,
        headers: result.headers.map(([key, value]) => [key, value]), body: result.body, truncated: result.truncated
      }
    : { ok: false, code: result.code, message: result.message }
}

function cleanSnapshot(saved: ResponseSnapshot): ResponseSnapshot {
  return {
    index: saved.index, title: saved.title, requestHash: saved.requestHash,
    ...(saved.cardHash ? { cardHash: saved.cardHash } : {}),
    completedAt: saved.completedAt, result: cleanResult(saved.result)
  }
}

function decode(value: unknown): ResponseSnapshot[] {
  if (!object(value)) throw failure()
  if (value.version === 1 && value.remember === true && (value.snapshot === null || validSnapshot(value.snapshot))) {
    return value.snapshot === null ? [] : [cleanSnapshot(value.snapshot as ResponseSnapshot)]
  }
  if ((value.version === 2 && value.remember === true || value.version === 3) &&
    Array.isArray(value.snapshots) && value.snapshots.length <= MAX_SAVED_RESPONSES &&
    value.snapshots.every(validSnapshot) && bytes(value.snapshots) <= MAX_SAVED_BYTES) {
    const snapshots = value.snapshots.map((saved) => cleanSnapshot(saved as ResponseSnapshot))
    if (new Set(snapshots.map(responseKey)).size !== snapshots.length) throw failure()
    return snapshots
  }
  throw failure()
}

// One queue covers reads, writes, Clear and maintenance from every frame.
// Nothing here sends HTTP, logs data, or stores request sources/credentials.
export function createResponseStore(storage: Pick<StorageApi, 'get' | 'set' | 'delete' | 'keys'>, now = Date.now) {
  const memory = new Map<string, CachedRecord>()
  let queue: Promise<unknown> = Promise.resolve()
  let latestWrite = 0
  const serial = <T>(action: () => Promise<T>): Promise<T> => {
    const pending = queue.then(action).catch(() => { throw failure() })
    queue = pending.catch(() => {})
    return pending
  }
  const scope = (panel: string, id?: string | null) => {
    if (id !== undefined && id !== null && !validResponseId(id)) throw failure()
    return { key: id ? `file:${id}` : `panel:${panel}`, disk: id ? prefix + fingerprint(id) : null }
  }
  const cache = (key: string, record: CachedRecord) => {
    memory.delete(key)
    memory.set(key, record)
    if (memory.size > 64) memory.delete(memory.keys().next().value!)
    return record
  }
  const unexpired = <T extends ResponseSnapshot>(snapshots: T[]) =>
    snapshots.filter((saved) => saved.completedAt > now() - RESPONSE_RETENTION_MS)
  const persist = async (disk: string, snapshots: CachedSnapshot[], updatedAt: number) => {
    const durable = snapshots.filter((saved) => !saved.transient).map(cleanSnapshot)
    if (!durable.length) await storage.delete(disk)
    else await storage.set(disk, { version: 3, snapshots: durable, updatedAt })
  }
  const load = async (key: string, disk: string | null): Promise<CachedRecord> => {
    const cached = memory.get(key)
    if (cached) {
      const snapshots = unexpired(cached.snapshots)
      if (snapshots.length === cached.snapshots.length) return cached
      // Maintenance retries any failed disk cleanup; expired data is never returned.
      return cache(key, { ...cached, snapshots })
    }
    if (disk) {
      const value = await storage.get(disk)
      if (value !== null) {
        const original = decode(value)
        const snapshots = unexpired(original)
        const record: CachedRecord = { snapshots }
        if (snapshots.length !== original.length || !snapshots.length) {
          try { await persist(disk, snapshots, snapshots.at(-1)?.completedAt ?? 0) }
          catch { record.storageError = true }
        }
        return cache(key, record)
      }
    }
    return cache(key, { snapshots: [] })
  }
  const write = async (disk: string | null, record: CachedRecord) => {
    if (disk) {
      const keys = (await storage.keys()).filter((key) => key.startsWith(prefix))
      // Write before purging: a rejected write must not destroy another file's data.
      latestWrite = Math.max(now(), latestWrite + 1)
      await persist(disk, record.snapshots, latestWrite)
      try {
        const count = keys.filter((key) => key !== disk).length + (record.snapshots.some((saved) => !saved.transient) ? 1 : 0)
        if (count <= maxEntries) return true
        const candidates = await Promise.all(keys.filter((key) => key !== disk).map(async (key) => {
          const value = await storage.get(key)
          const date = object(value) && typeof value.updatedAt === 'number' ? value.updatedAt
            : object(value) && validSnapshot(value.snapshot) ? value.snapshot.completedAt : 0
          return { key, date }
        }))
        candidates.sort((a, b) => a.date - b.date || a.key.localeCompare(b.key))
        for (const old of candidates.slice(0, count - maxEntries)) {
          await storage.delete(old.key)
          // Drop the cached set too; a later save must not resurrect evicted results.
          for (const key of memory.keys()) {
            if (key.startsWith('file:') && prefix + fingerprint(key.slice(5)) === old.key) {
              memory.delete(key)
            }
          }
        }
      } catch {
        // The current file WAS persisted. Report the separate cleanup failure.
        return false
      }
    }
    return true
  }
  return {
    cleanup() {
      return serial(async () => {
        for (const [key, record] of memory) memory.set(key, { ...record, snapshots: unexpired(record.snapshots) })
        let failed = false
        const candidates: { key: string; date: number }[] = []
        for (const key of (await storage.keys()).filter((key) => key.startsWith(prefix))) {
          try {
            const value = await storage.get(key)
            if (value === null) continue
            const original = decode(value)
            const snapshots = unexpired(original)
            const date = object(value) && typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt)
              ? value.updatedAt : snapshots.at(-1)?.completedAt ?? 0
            if (snapshots.length !== original.length || !snapshots.length) await persist(key, snapshots, date)
            if (snapshots.length) candidates.push({ key, date })
          } catch { failed = true }
        }
        candidates.sort((a, b) => a.date - b.date || a.key.localeCompare(b.key))
        for (const old of candidates.slice(0, Math.max(0, candidates.length - maxEntries))) {
          try {
            await storage.delete(old.key)
            for (const key of memory.keys()) {
              if (key.startsWith('file:') && prefix + fingerprint(key.slice(5)) === old.key) memory.delete(key)
            }
          } catch { failed = true }
        }
        if (failed) throw failure()
      })
    },
    read(panel: string, id?: string | null) {
      return serial(async () => {
        const { key, disk } = scope(panel, id)
        return view(await load(key, disk))
      })
    },
    get(panel: string, id: string | null | undefined, hash: string) {
      return serial(async () => {
        if (typeof hash !== 'string' || !/^(?:[a-f0-9]{64}|legacy:\d+)$/.test(hash)) throw failure()
        const { key, disk } = scope(panel, id)
        const saved = (await load(key, disk)).snapshots.find((saved) => responseKey(saved) === hash)
        return saved ? publicSnapshot(saved) : null
      })
    },
    save(panel: string, id: string | null | undefined, input: ResponseInput) {
      return serial(async () => {
        const { key, disk } = scope(panel, id)
        if (!object(input) || !validCardSource(input.source) || !validResult(input.result) ||
          !Number.isSafeInteger(input.index) || input.index < 0 || typeof input.title !== 'string' || input.title.length > 512 ||
          input.cardSource !== undefined && !validCardSource(input.cardSource) ||
          input.activeCards !== undefined && (!Array.isArray(input.activeCards) || input.activeCards.length > 2048 ||
            !input.activeCards.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)))) throw failure()
        const current = await load(key, disk)
        const saved: CachedSnapshot = {
          index: input.index, title: input.title, requestHash: fingerprint(input.source),
          ...(input.cardSource !== undefined ? { cardHash: fingerprint(input.cardSource) } : {}),
          completedAt: Math.max(now(), (current.snapshots[current.snapshots.length - 1]?.completedAt ?? 0) + 1),
          ...(hasNoLogDirective(input.source) ? { transient: true as const } : {}),
          result: cleanResult(input.result)
        }
        const snapshots = current.snapshots.filter((old) => responseKey(old) !== responseKey(saved) &&
          (!old.cardHash || !input.activeCards || input.activeCards.includes(old.cardHash)) &&
          // Replace an old-format result the first time its original card runs again.
          !(saved.cardHash && !old.cardHash && old.index === saved.index))
        snapshots.push(saved)
        while (snapshots.length > MAX_SAVED_RESPONSES || bytes(snapshots) > MAX_SAVED_BYTES) snapshots.shift()
        const record: CachedRecord = { snapshots }
        cache(key, record)
        try {
          if (!await write(disk, record)) return view(cache(key, { ...record, storageError: true }))
        } catch {
          return view(cache(key, { ...record, storageError: true }))
        }
        return view(record)
      })
    },
    clear(panel: string, id?: string | null) {
      return serial(async () => {
        const { key, disk } = scope(panel, id)
        // Explicit Clear can also recover an unreadable/corrupt saved record.
        if (disk) await storage.delete(disk)
        return view(cache(key, { snapshots: [] }))
      })
    },
    matches(source: string, hash: string) {
      return validCardSource(source) && typeof hash === 'string' && fingerprint(source) === hash
    },
    identify(sources: string[]) {
      if (!Array.isArray(sources) || sources.length > 2048 || !sources.every(validCardSource) || bytes(sources) > 512 * 1024) throw failure()
      return sources.map(fingerprint)
    }
  }
}
