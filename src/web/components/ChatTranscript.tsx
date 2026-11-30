import { LoaderCircle } from '@lucide/vue'
import { t } from '#/web/i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { Message } from '#/shared/chat.ts'
import inboxIcon from '#/web/inbox-icon.svg?no-inline'
import { useInbox } from '#/web/stores/inbox.ts'
import { AttachmentChips } from '#/web/components/AttachmentChips.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { MessageBody, prepareReplies, repliesReady } from '#/web/components/MessageBody.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { TurnProgress } from '#/web/components/TurnProgress.tsx'

function renderMessage(message: Message, sending = false) {
  return (
    <article
      class={['message', message.role]}
      key={message.id}
      aria-label={t(message.role === 'user' ? 'you' : 'assistant')}
    >
      {sending && (
        <span class="message-sending" role="status">
          <LoaderCircle class="activity-spinner" size={14} aria-hidden="true" />
          <span class="sr-only">{t('sending')}</span>
        </span>
      )}
      <div class="bubble">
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
    openingConversation: Boolean,
  },
  setup(props) {
    const inbox = useInbox()
    const transcript = ref<HTMLDivElement | null>(null)
    const content = ref<HTMLDivElement>()
    const messageList = ref<HTMLElement>()
    const earlierButton = ref<HTMLButtonElement>()
    let following = true

    function followBottom() {
      following = true
      const view = transcript.value
      if (view) view.scrollTop = view.scrollHeight
    }

    watch(
      [() => inbox.navigation, () => inbox.loading],
      ([, loading]) => {
        if (!loading) followBottom()
      },
      { flush: 'post' },
    )
    watch(
      [() => inbox.selectedId, () => inbox.outgoingMessage?.message],
      ([id, message]) => {
        if (id || message) prepareReplies()
        if (message && inbox.outgoingMessage?.sending) followBottom()
      },
      { immediate: true, flush: 'post' },
    )
    watch([transcript, content], ([view, body], _, onCleanup) => {
      if (!view || !body) return
      const observer = new ResizeObserver(() => {
        if (following) followBottom()
      })
      observer.observe(view)
      observer.observe(body)
      onCleanup(() => observer.disconnect())
    })

    function onScroll() {
      const view = transcript.value
      if (view) following = view.scrollHeight - view.scrollTop - view.clientHeight <= 1
    }

    watch(
      [() => inbox.navigation, () => inbox.loadingOlder, () => inbox.turns],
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
      const initialLoad = props.starting || (!hasContent && (inbox.loading || preparingReply))
      const loadError = props.startupError ?? inbox.conversationError
      return (
        <ScrollArea class="transcript-scroll" renderViewport={({ viewport, content: registerContent }) => (
          <div class="scroll-area-viewport transcript" ref={(value) => {
            transcript.value = value instanceof HTMLDivElement ? value : null
            viewport(value)
          }} onScroll={onScroll} tabindex={0} role="region" aria-label={t('messages')}>
            <div class="transcript-content" ref={(value) => {
              content.value = value instanceof HTMLDivElement ? value : undefined
              registerContent(value)
            }}>
              {(initialLoad || loadError) && (
                <LoadStatus
                  label={props.openingConversation ? 'loadingConversation' : 'loading'}
                  error={loadError}
                  retry={props.starting ? props.retryStartup : inbox.refreshCurrent}
                  retryWhileLoading={props.checkingSession}
                />
              )}
              {inbox.turnCursor && (
                <button
                  ref={earlierButton}
                  class="quiet-button earlier"
                  type="button"
                  aria-disabled={inbox.loadingOlder || undefined}
                  onClick={() => void inbox.loadEarlier()}
                >
                  {inbox.loadingOlder ? t('loading') : t('loadEarlier')}
                </button>
              )}
              {!initialLoad && !loadError && !hasContent && (
                <div class="empty-chat">
                  <img class="empty-icon" src={inboxIcon} alt="" />
                  {inbox.showArchived ? <h2>{t('archivedConversations')}</h2> : (
                    <>
                      <h2>{t(inbox.activeWorkspaceId ? 'startConversation' : 'noOpenWorkspaces')}</h2>
                      <p>{t(inbox.activeWorkspaceId ? 'startConversationDescription' : 'openWorkspaceToStart')}</p>
                    </>
                  )}
                </div>
              )}
              <div class="messages" ref={messageList}>
                {inbox.allTurns.map((turn) => {
                  const isLive = turn.id === liveTurn?.id
                  const messages = turn.messages.filter(visibleMessage)
                  const assistant = messages.findIndex((message) => message.role === 'assistant')
                  const inTurn = outgoing?.turnId === turn.id
                  const boundary = assistant === -1 ? messages.length : assistant
                  if (!messages.length && !turn.activity && !turn.error && !isLive && !inTurn) return null
                  return (
                    <div class="transcript-turn" key={turn.id}>
                      {inTurn && outgoingBubble}
                      {messages.slice(0, boundary).map((message) => renderMessage(message))}
                      <TurnProgress
                        turn={turn}
                        awaitingApproval={isLive && inbox.live.approvals.length > 0}
                        offline={inbox.connection === 'offline'}
                      />
                      {messages.slice(boundary).map((message) => renderMessage(message))}
                      {turn.error && <p role={isLive ? 'alert' : undefined} class="turn-error">{turn.error}</p>}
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
