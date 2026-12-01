import { watch } from 'vue'
import type { useInbox } from '#/web/inbox/inbox-store.ts'

function deleteBackward(input: HTMLTextAreaElement, unit: 'line' | 'word') {
  const { value, selectionStart, selectionEnd } = input
  let start = selectionStart
  if (start === selectionEnd && start > 0) {
    const lineStart = value.lastIndexOf('\n', start - 1) + 1
    if (unit === 'line') {
      start = lineStart
    } else {
      while (start > lineStart && /\s/u.test(value.charAt(start - 1))) start--
      while (start > lineStart && /\S/u.test(value.charAt(start - 1))) start--
    }
  }
  if (start === selectionEnd) return

  const document = input.ownerDocument
  if (document.activeElement === input) {
    // Use the browser edit so the deletion can be undone.
    input.setSelectionRange(start, selectionEnd)
    document.execCommand?.('delete')
  }
  if (input.value === value) input.setRangeText('', start, selectionEnd, 'end')
}

export function useComposerShortcuts(inbox: ReturnType<typeof useInbox>) {
  const isMac = navigator.platform.startsWith('Mac')
  let history: { entries: readonly string[]; index: number } | undefined

  function leaveHistory() {
    history = undefined
  }

  watch([() => inbox.navigation, () => inbox.activeWorkspaceId], leaveHistory)

  function browseHistory(direction: -1 | 1, input: HTMLTextAreaElement): string | undefined {
    if (!history) {
      if (direction === 1 || input.value !== '') return
      const { maxLength } = input
      const entries = maxLength < 0 ? inbox.sentMessageTexts : inbox.sentMessageTexts.filter((text) => text.length <= maxLength)
      if (!entries.length) return
      // Keep the positions stable while the transcript refreshes or loads an older page.
      history = { entries, index: entries.length }
    }
    history.index = Math.max(0, history.index + direction)
    if (history.index < history.entries.length) return history.entries[history.index]
    leaveHistory()
    return ''
  }

  function onSubmit(event: Event) {
    event.preventDefault()
    if (!inbox.canSend) return
    leaveHistory()
    void inbox.sendMessage()
  }

  function onInput(event: Event) {
    leaveHistory()
    inbox.draft = (event.currentTarget as HTMLTextAreaElement).value
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || inbox.draftSending) return
    const input = event.currentTarget as HTMLTextAreaElement
    const { key, ctrlKey, altKey, metaKey, shiftKey } = event

    if (!ctrlKey && !altKey && !metaKey && !shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
      const text = browseHistory(key === 'ArrowUp' ? -1 : 1, input)
      if (text === undefined) return
      event.preventDefault()
      if (text !== input.value) input.value = text
      const caret = input.value.length
      input.setSelectionRange(caret, caret)
      if (inbox.draft !== input.value) inbox.draft = input.value
      return
    }

    leaveHistory()
    if (key === 'Enter' && !shiftKey) {
      onSubmit(event)
      return
    }

    if (!ctrlKey || altKey || metaKey || shiftKey) return
    const letter = key.toLowerCase()
    if (letter !== 'u' && !(isMac && letter === 'w')) return
    event.preventDefault()
    deleteBackward(input, letter === 'u' ? 'line' : 'word')
    if (inbox.draft !== input.value) inbox.draft = input.value
  }

  return { onInput, onKeydown, onPointerdown: leaveHistory, onSubmit }
}
