import { nextTick, ref, watch } from 'vue'
import type { useInbox } from '#/web/inbox/inbox-store.ts'

export function useTranscriptScroll(inbox: Pick<ReturnType<typeof useInbox>,
  'navigation' | 'loadingThreadHistory' | 'outgoingMessage' | 'loadingEarlierTurns' | 'turns' | 'turnCursor'
>) {
  const transcript = ref<HTMLDivElement | null>(null)
  const content = ref<HTMLDivElement>()
  const messageList = ref<HTMLElement>()
  const earlierButton = ref<HTMLButtonElement>()
  let following = true
  let lastBottom = 0
  let lastScrollTop = 0

  function bottomOf(view: HTMLElement) {
    return Math.max(0, view.scrollHeight - view.clientHeight)
  }

  function followBottom() {
    following = true
    const view = transcript.value
    if (!view) return
    lastBottom = bottomOf(view)
    if (view.scrollTop !== lastBottom) view.scrollTop = lastBottom
    lastScrollTop = view.scrollTop
  }

  watch(
    [() => inbox.navigation, () => inbox.loadingThreadHistory],
    ([, loading]) => {
      if (!loading) followBottom()
    },
    { flush: 'post' },
  )
  watch(
    () => inbox.outgoingMessage?.message,
    (message) => {
      if (message && inbox.outgoingMessage?.sending) followBottom()
    },
    { immediate: true, flush: 'post' },
  )
  watch([transcript, content], ([view, body], [previousView], onCleanup) => {
    if (!view || !body) return
    if (view !== previousView) {
      lastBottom = 0
      lastScrollTop = view.scrollTop
    }
    const observer = new ResizeObserver(() => updateScroll(view, true))
    observer.observe(view)
    observer.observe(body, { box: 'border-box' })
    onCleanup(() => observer.disconnect())
  })

  function updateScroll(view: HTMLDivElement, resized: boolean) {
    const bottom = bottomOf(view)
    const top = view.scrollTop
    if (bottom !== lastBottom) {
      // A resize can arrive before the scroll event. Respect a viewport that
      // moved away from the previous bottom, allowing for the browser's clamp.
      if (top < Math.min(lastBottom, bottom) - 1) {
        following = false
      } else if (lastScrollTop < lastBottom - 1 && bottom > lastBottom && top > lastBottom && bottom - top <= 1) {
        // A scroll can also reach a newly extended bottom before resize is delivered.
        following = true
      }
      if (!resized) return
    } else if (top !== lastScrollTop) {
      following = bottom - top <= 1
    }

    if (resized && following) {
      followBottom()
    } else {
      lastBottom = bottom
      lastScrollTop = top
    }
  }

  function onScroll(event: Event) {
    updateScroll(event.currentTarget as HTMLDivElement, false)
  }

  watch(
    [() => inbox.navigation, () => inbox.loadingEarlierTurns, () => inbox.turns],
    async ([version, loading, turns], [previousVersion, wasLoading, previousTurns]) => {
      const view = transcript.value
      const list = messageList.value
      if (!view || !list || version !== previousVersion || loading || !wasLoading || turns === previousTurns) return

      if (!inbox.turnCursor && document.activeElement === earlierButton.value) {
        view.focus({ preventScroll: true })
      }

      // Before Vue inserts the older page, remember what is visible now.
      const viewportTop = view.getBoundingClientRect().top
      const anchor = Array.from(list.children).find((element) => element.getBoundingClientRect().bottom > viewportTop)
      if (!anchor) return
      const top = anchor.getBoundingClientRect().top
      await nextTick()
      if (version === inbox.navigation && view.contains(anchor)) {
        // The browser may already have compensated for some or all of the insertion.
        view.scrollTop += anchor.getBoundingClientRect().top - top
      }
    },
  )

  return { transcript, content, messageList, earlierButton, onScroll }
}
