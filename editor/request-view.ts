import {
  validRequestVariableMap,
  type RequestVariableMap
} from '../src/http/request-variables'
import { requestTokens, type RequestToken } from './request-highlight'

export type RequestViewToken = RequestToken & { variableIndex?: number }

export function requestViewTokens(
  text: string,
  variables: RequestVariableMap,
  revealed: readonly boolean[]
): RequestViewToken[] {
  const highlighted = requestTokens(text)
  const tokens: RequestViewToken[] = []
  let textOffset = 0
  let highlightIndex = 0
  let highlightOffset = 0
  let variableIndex = 0

  while (textOffset < text.length || variableIndex < variables.length) {
    const variable = variables[variableIndex]
    if (variable && variable.start === textOffset) {
      const shown = revealed[variableIndex] === true
      tokens.push({
        kind: 'variable',
        text: shown
          ? text.slice(variable.start, variable.start + variable.length) || 'Empty value'
          : `{{${variable.name}}}`,
        variableIndex
      })
      if (variable.length) {
        textOffset += variable.length
        while (highlightIndex < highlighted.length &&
          highlightOffset + highlighted[highlightIndex].text.length <= textOffset) {
          highlightOffset += highlighted[highlightIndex].text.length
          highlightIndex++
        }
      }
      variableIndex++
      continue
    }

    const token = highlighted[highlightIndex]
    if (!token) break
    const tokenEnd = highlightOffset + token.text.length
    if (tokenEnd <= textOffset) {
      highlightOffset = tokenEnd
      highlightIndex++
      continue
    }
    const segmentEnd = variable && variable.start > textOffset
      ? Math.min(tokenEnd, variable.start)
      : tokenEnd
    if (segmentEnd <= textOffset) break
    tokens.push({ kind: token.kind, text: text.slice(textOffset, segmentEnd) })
    textOffset = segmentEnd
    if (textOffset === tokenEnd) {
      highlightOffset = tokenEnd
      highlightIndex++
    }
  }
  return tokens
}

export function requestViewText(
  text: string,
  variables: RequestVariableMap,
  revealed: readonly boolean[]
): string {
  return requestViewTokens(text, variables, revealed).map(({ text }) => text).join('')
}

export type RequestViewCapture = {
  identity: object
  text: string
  variables?: RequestVariableMap
}

export function createRequestViewer(
  pre: HTMLPreElement,
  toggle: HTMLButtonElement,
  copyButton: HTMLButtonElement,
  copy: (text: string) => Promise<void>,
  info?: HTMLElement,
  copyStatus?: HTMLElement
) {
  let capture: RequestViewCapture | null = null
  let identity: object | undefined
  let variables: RequestVariableMap = []
  let legacy = false
  let shownCapture = false
  let revealed: boolean[] = []
  let occurrences: HTMLButtonElement[] = []
  let copyGeneration = 0
  const eyeIcon = toggle.querySelector<SVGElement>('[data-icon="eye"]')
  const eyeOffIcon = toggle.querySelector<SVGElement>('[data-icon="eye-off"]')

  const updateIcon = (showing: boolean) => {
    if (eyeIcon) eyeIcon.hidden = showing
    if (eyeOffIcon) eyeOffIcon.hidden = !showing
  }

  const updateToggle = () => {
    if (!capture) {
      toggle.hidden = true
      updateIcon(false)
      return
    }
    if (legacy) {
      toggle.hidden = false
      const label = shownCapture ? 'Hide captured request' : 'Show captured request'
      toggle.setAttribute('aria-label', label)
      toggle.title = label
      toggle.setAttribute('aria-pressed', String(shownCapture))
      updateIcon(shownCapture)
      return
    }
    const any = variables.length > 0
    toggle.hidden = !any
    const allRevealed = revealed.every(Boolean)
    const label = allRevealed ? 'Hide all variable values' : 'Show all variable values'
    toggle.setAttribute('aria-label', label)
    toggle.title = label
    toggle.setAttribute('aria-pressed', String(allRevealed))
    updateIcon(allRevealed)
  }

  const updateInfo = () => {
    if (!info) return
    info.hidden = !capture || !legacy
    info.textContent = capture && legacy
      ? 'Variables could not be hidden individually. Use the eye button to show or hide the full captured request.'
      : ''
  }

  const visibleText = () => {
    if (!capture) return ''
    if (legacy) return shownCapture ? capture.text : ''
    return requestViewText(capture.text, variables, revealed)
  }

  const updateCopyButton = () => {
    copyButton.disabled = !capture || legacy && !shownCapture
  }

  const setCopyStatus = (message: string) => {
    if (copyStatus) copyStatus.textContent = message
  }

  const updateOccurrence = (index: number) => {
    const button = occurrences[index]
    const range = variables[index]
    if (!button || !range || !capture) return
    const shown = revealed[index] === true
    const value = shown ? capture.text.slice(range.start, range.start + range.length) : ''
    button.textContent = shown ? value || 'Empty value' : `{{${range.name}}}`
    if (!shown) {
      button.setAttribute('aria-label', `Show captured value for ${range.name}`)
      button.title = `Show captured value for ${range.name}`
    } else if (!value) {
      button.setAttribute('aria-label', `Hide captured value for ${range.name}. Empty value.`)
      button.title = 'Captured value is empty.'
    } else {
      button.setAttribute('aria-label', `Hide captured value for ${range.name}: ${value}`)
      button.title = `Hide captured value for ${range.name}`
    }
    button.setAttribute('aria-pressed', String(shown))
  }

  const renderPre = (interactive: boolean) => {
    if (!capture) return
    const fragment = document.createDocumentFragment()
    occurrences = []
    const tokens = interactive
      ? requestViewTokens(capture.text, variables, revealed)
      : requestTokens(capture.text)
    for (const token of tokens) {
      if (token.variableIndex !== undefined) {
        const index = token.variableIndex
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'request-variable-value'
        button.addEventListener('click', () => {
          copyGeneration++
          revealed[index] = !revealed[index]
          updateOccurrence(index)
          updateToggle()
          setCopyStatus('')
        })
        occurrences[index] = button
        fragment.append(button)
        updateOccurrence(index)
      } else if (token.kind === 'plain') {
        fragment.append(document.createTextNode(token.text))
      } else {
        const span = document.createElement('span')
        span.className = `request-token-${token.kind}`
        span.textContent = token.text
        fragment.append(span)
      }
    }
    pre.replaceChildren(fragment)
  }

  toggle.addEventListener('click', () => {
    if (!capture) return
    copyGeneration++
    if (legacy) {
      shownCapture = !shownCapture
      if (shownCapture) renderPre(false)
      else pre.replaceChildren()
    } else {
      const show = !revealed.every(Boolean)
      revealed = revealed.map(() => show)
      revealed.forEach((_value, index) => updateOccurrence(index))
    }
    updateToggle()
    updateCopyButton()
    setCopyStatus('')
  })

  copyButton.addEventListener('click', async () => {
    if (!capture || copyButton.disabled) return
    const ownGeneration = ++copyGeneration
    const ownIdentity = identity
    setCopyStatus('')
    try {
      await copy(visibleText())
      if (ownGeneration === copyGeneration && identity === ownIdentity) {
        setCopyStatus('Visible request copied.')
      }
    } catch {
      if (ownGeneration === copyGeneration && identity === ownIdentity) {
        setCopyStatus('Could not copy the visible request.')
      }
    }
  })

  return {
    update(next: RequestViewCapture | null, emptyText = '') {
      if (!next) {
        copyGeneration++
        capture = null
        identity = undefined
        variables = []
        legacy = false
        shownCapture = false
        revealed = []
        occurrences = []
        pre.textContent = emptyText
        updateInfo()
        updateToggle()
        updateCopyButton()
        setCopyStatus('')
        return
      }
      if (identity !== next.identity) {
        copyGeneration++
        identity = next.identity
        capture = next
        setCopyStatus('')
        const valid = validRequestVariableMap(next.text, next.variables)
        legacy = !valid
        variables = valid ? next.variables! : []
        shownCapture = false
        revealed = variables.map(() => false)
        if (legacy) pre.replaceChildren()
        else renderPre(true)
      } else {
        capture = next
      }
      updateInfo()
      updateToggle()
      updateCopyButton()
    },
    reset() {
      if (!capture) return
      copyGeneration++
      shownCapture = false
      revealed = variables.map(() => false)
      if (legacy) pre.replaceChildren()
      else revealed.forEach((_value, index) => updateOccurrence(index))
      updateInfo()
      updateToggle()
      updateCopyButton()
      setCopyStatus('')
    }
  }
}
