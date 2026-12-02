function copyUsingSelection(text: string): boolean {
  const focused = document.activeElement as HTMLElement | null
  const selection = document.getSelection()
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
    : []
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.style.cssText = 'position:fixed;left:-10000px;top:0;opacity:0'
  document.body.append(field)
  try {
    field.select()
    return document.execCommand('copy')
  } finally {
    field.remove()
    focused?.focus({ preventScroll: true })
    if (selection) {
      selection.removeAllRanges()
      for (const range of ranges) selection.addRange(range)
    }
  }
}

export async function writeClipboard(
  text: string,
  writeText = (value: string) => navigator.clipboard.writeText(value),
  fallback = copyUsingSelection
): Promise<void> {
  try {
    await writeText(text)
    return
  } catch {
    // Isolated frames can lack Clipboard API access. Try the browser's
    // selection-based copy without requesting additional host permissions.
  }
  if (!fallback(text)) throw new Error('Clipboard unavailable')
}
