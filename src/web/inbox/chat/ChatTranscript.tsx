import { LoaderCircle } from '@lucide/vue'
import { t } from '#/web/i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { Message } from '#/shared/threads.ts'
import inboxIcon from '#/web/inbox-icon.svg?no-inline'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { AttachmentChips } from '#/web/inbox/chat/AttachmentChips.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { MessageBody, prepareReplies, repliesReady } from '#/web/inbox/chat/MessageBody.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { TurnProgress } from '#/web/inbox/chat/TurnProgress.tsx'

function renderMessage(message: Message, sending = false) {
  return (
    <article
      class={['flex min-w-0 items-start', message.role === 'user' && 'justify-end']}
      key={message.id}
      aria-label={t(message.role === 'user' ? 'you' : 'assistant')}
    >
      {sending && (
        <span class="inline-flex flex-none [margin-block-start:0.7rem] me-[0.45rem]" role="status">
          <LoaderCircle class="activity-spinner" size={14} aria-hidden="true" />
          <span class="sr-only">{t('sending')}</span>
        </span>
      )}
      <div class={[
        'min-w-0 max-w-[min(100%,42rem)] rounded-panel border px-[0.7rem] py-[0.45rem] text-message leading-message whitespace-pre-wrap wrap-anywhere',
        message.role === 'user' ? 'border-accent-border bg-accent-surface' : 'border-line bg-muted-surface',
      ]}>
        {!!message.attachments?.length && <AttachmentChips names={message.attachments} />}
        {message.text && <MessageBody message={message} />}
      </div>
    </article>
  )
}

export const ChatTranscript = defineComponent({
  props: {
    starting: Boolean,
    startupError: { type: Error as PropType<Error | null>, default: null },
    retryStartup: Function as PropType<() => unknown>,
    checkingSession: Boolean,
    openingThread: Boolean,
  },
  setup(props) {
    const inbox = useInbox()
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
      [() => inbox.selectedThreadId, () => inbox.outgoingMessage?.message],
      ([id, message]) => {
        if (id || message) prepareReplies()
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

    return () => {
      const liveTurn = inbox.live.turn
      const outgoing = inbox.outgoingMessage
      const outgoingBubble = outgoing && renderMessage(outgoing.message, outgoing.sending)
      const hasMessage = (message: Message) => Boolean(message.text || message.attachments?.length)
      const preparingReply = !repliesReady.value && inbox.allTurns.some((turn) =>
        turn.messages.some((message) => message.role === 'assistant' && hasMessage(message)),
      )
      const visibleMessage = (message: Message) => hasMessage(message) && (message.role === 'user' || repliesReady.value)
      const hasContent = outgoing || inbox.active || inbox.allTurns.some((turn) =>
        turn.activity || turn.error || turn.messages.some(visibleMessage),
      )
      const initialLoad = props.starting || (!hasContent && (inbox.loadingThreadHistory || preparingReply))
      const loadError = props.startupError ?? inbox.threadHistoryError
      return (
        <ScrollArea class="flex-1" renderViewport={({ viewport, content: registerContent }) => (
          <div class="scroll-area-viewport overflow-x-hidden overflow-y-auto" ref={(value) => {
            transcript.value = value instanceof HTMLDivElement ? value : null
            viewport(value)
          }} onScroll={onScroll} tabindex={0} role="region" aria-label={t('messages')}>
            <div class="transcript-content flex flex-col min-h-full py-[1.2rem] px-[var(--transcript-inset)]" ref={(value) => {
              content.value = value instanceof HTMLDivElement ? value : undefined
              registerContent(value)
            }}>
              {(initialLoad || loadError) && (
                <LoadStatus
                  label={props.openingThread ? 'loadingThread' : 'loading'}
                  error={loadError}
                  retry={props.starting ? props.retryStartup : inbox.refreshThreadHistory}
                  retryWhileLoading={props.checkingSession}
                />
              )}
              {inbox.turnCursor && (
                <button
                  ref={earlierButton}
                  class="quiet-button earlier self-center mb-4"
                  type="button"
                  aria-disabled={inbox.loadingEarlierTurns || undefined}
                  onClick={() => void inbox.loadEarlierTurns()}
                >
                  {inbox.loadingEarlierTurns ? t('loading') : t('loadEarlier')}
                </button>
              )}
              {!initialLoad && !loadError && !hasContent && (
                <div class="grid justify-items-center gap-[0.45rem] m-auto pt-4 px-0 pb-8 text-center">
                  <img class="w-[2.9rem] h-[2.9rem] mb-[0.35rem]" src={inboxIcon} alt="" />
                  {inbox.showArchived ? <h2 class="text-inbox-base font-semibold">{t('archivedThreads')}</h2> : (
                    <>
                      <h2 class="text-inbox-base font-semibold">{t(inbox.activeWorkspaceId ? 'startThread' : 'noOpenWorkspaces')}</h2>
                      <p class="text-ui text-muted">{t(inbox.activeWorkspaceId ? 'startThreadDescription' : 'openWorkspaceToStart')}</p>
                    </>
                  )}
                </div>
              )}
              <div class="mx-auto grid w-full max-w-[53rem] gap-4" ref={messageList}>
                {inbox.allTurns.map((turn) => {
                  const isLive = turn.id === liveTurn?.id
                  const messages = turn.messages.filter(visibleMessage)
                  const assistant = messages.findIndex((message) => message.role === 'assistant')
                  const inTurn = outgoing?.turnId === turn.id
                  const boundary = assistant === -1 ? messages.length : assistant
                  if (!messages.length && !turn.activity && !turn.error && !isLive && !inTurn) return null
                  return (
                    <div class="grid min-w-0 gap-[0.65rem]" key={turn.id}>
                      {inTurn && outgoingBubble}
                      {messages.slice(0, boundary).map((message) => renderMessage(message))}
                      <TurnProgress
                        turn={turn}
                        awaitingApproval={isLive && inbox.live.approvals.length > 0}
                        offline={inbox.connection === 'offline'}
                      />
                      {messages.slice(boundary).map((message) => renderMessage(message))}
                      {turn.error && <p role={isLive ? 'alert' : undefined} class="text-danger-text wrap-anywhere">{turn.error}</p>}
                    </div>
                  )
                })}
                {!outgoing?.turnId && outgoingBubble}
                {preparingReply && hasContent && !inbox.active && <LoadStatus />}
              </div>
            </div>
          </div>
        )} />
      )
    }
  },
})
