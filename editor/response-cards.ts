import type { RequestBlock } from '../src/http/requests'
import type { ResponseEntry } from '../src/responses'

// A card's unresolved source is stable across environment changes and reordering.
// Identical cards are deliberately position/count scoped: an edit must not assign
// a deleted duplicate's response to its neighbour.
export function cardSources(requests: readonly RequestBlock[]): string[] {
  const sources = requests.map((block) => JSON.stringify([block.title, block.source]))
  const counts = new Map<string, number>()
  for (const source of sources) counts.set(source, (counts.get(source) ?? 0) + 1)
  return sources.map((source, index) => counts.get(source)! > 1
    ? JSON.stringify([source, counts.get(source), index]) : source)
}

export const entryKey = (entry: Pick<ResponseEntry, 'cardHash' | 'index'>) => entry.cardHash ?? `legacy:${entry.index}`
export const isCardSelected = (state: { selected: number }, index: number) => state.selected === index
export const outcome = (entry: ResponseEntry | undefined) => !entry ? ''
  : entry.status !== null && entry.status >= 200 && entry.status < 300 ? 'success'
  : entry.status !== null && entry.status >= 300 && entry.status < 400 ? 'warning' : 'error'
