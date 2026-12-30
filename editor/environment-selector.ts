import type { EnvironmentOption } from '../src/http/environments'

const NO_ENVIRONMENT_ID = ''
const NO_ENVIRONMENT_NAME = 'No environment'

type EnvironmentKeyEvent = Pick<KeyboardEvent,
  'key' | 'defaultPrevented' | 'isComposing' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>

export function environmentKeyAction(event: EnvironmentKeyEvent, editing: boolean, searchVisible: boolean) {
  if (event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape') return 'close'
  if (event.altKey || event.ctrlKey || event.metaKey) return

  if (!event.shiftKey && event.key === 'ArrowDown') return 'next'
  if (!event.shiftKey && event.key === 'ArrowUp') return 'previous'
  if (editing) return event.key === 'Enter' ? 'confirm' : undefined

  if (searchVisible && event.key === 'Backspace') return 'erase'
  // Space must still activate the focused button. Inside the search it is ordinary text.
  if (event.key.trim() && [...event.key].length === 1) return 'type'
}

export function filterEnvironmentOptions(
  options: readonly EnvironmentOption[],
  query: string
): EnvironmentOption[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...options]
  return options.filter((option) => option.name.toLowerCase().includes(needle))
}

export class EnvironmentSelectorModel {
  private options: readonly EnvironmentOption[] = []
  private selectedId = ''
  private disabled = true
  private busy = false
  private opened = false
  private search = ''
  private activeId: string | null = null

  get isOpen() { return this.opened }
  get query() { return this.search }
  get activeOptionId() { return this.activeId }

  sync(options: readonly EnvironmentOption[], selectedId: string, disabled: boolean, busy = false): boolean {
    const contextChanged = options !== this.options || disabled !== this.disabled
    this.options = options
    this.selectedId = selectedId
    this.disabled = disabled
    this.busy = busy
    if (contextChanged) this.close()
    else if (busy) this.activeId = null
    return contextChanged
  }

  open() {
    if (this.disabled) return false
    this.opened = true
    this.search = ''
    this.activeId = !this.busy && (this.selectedId === '' || this.options.some((option) => option.id === this.selectedId))
      ? this.selectedId : null
    return true
  }

  close() {
    this.opened = false
    this.search = ''
    this.activeId = null
  }

  setQuery(query: string) {
    this.search = query
    if (this.busy) {
      this.activeId = null
      return
    }
    const matches = this.visibleOptionIds()
    const currentMatches = this.activeId !== null && matches.includes(this.activeId)
    if (!currentMatches) {
      this.activeId = matches.includes(this.selectedId) ? this.selectedId : matches[0] ?? null
    }
  }

  moveActive(direction: -1 | 1) {
    if (this.busy) return null
    const visibleIds = this.visibleOptionIds()
    if (!visibleIds.length) {
      this.activeId = null
      return null
    }
    const index = this.activeId === null ? (direction > 0 ? -1 : visibleIds.length) : visibleIds.indexOf(this.activeId)
    this.activeId = visibleIds[Math.max(0, Math.min(visibleIds.length - 1, index + direction))]
    return this.activeId
  }

  setActive(id: string) {
    if (this.busy) return false
    if (!this.visibleOptionIds().includes(id)) return false
    if (this.activeId === id) return false
    this.activeId = id
    return true
  }

  confirm(): string | null {
    if (this.busy || this.activeId === null) return null
    if (!this.visibleOptionIds().includes(this.activeId)) return null
    return this.activeId
  }

  filteredOptions() {
    return filterEnvironmentOptions(this.options, this.search)
  }

  visibleOptionIds() {
    const needle = this.search.trim().toLowerCase()
    const noEnvironmentMatches = !needle || NO_ENVIRONMENT_NAME.toLowerCase().includes(needle)
    return [
      ...(noEnvironmentMatches ? [NO_ENVIRONMENT_ID] : []),
      ...this.filteredOptions().map((option) => option.id)
    ]
  }
}
