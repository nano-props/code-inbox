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
    const messageList = ref<HTMLElement>()
    let following = true

    async function scrollDown() {
      await nextTick()
      const view = transcript.value
      if (view) {
        following = true
        view.scrollTop = view.scrollHeight
      }
    }

    watch(
      [() => inbox.navigation, () => inbox.loading],
      ([, loading]) => {
        following = true
        if (!loading) void scrollDown()
      },
    )
    watch(
      [() => inbox.selectedId, () => inbox.outgoingMessage?.message],
      ([id, message]) => {
        if (id || message) prepareReplies()
        if (message?.id && inbox.outgoingMessage?.sending) void scrollDown()
      },
      { immediate: true },
    )
    watch(messageList, (element, _, onCleanup) => {
      if (!element) return
      const observer = new ResizeObserver(() => {
        if (following && !inbox.loadingOlder) void scrollDown()
      })
      observer.observe(element)
      onCleanup(() => observer.disconnect())
    })

    function onScroll() {
      const view = transcript.value
      if (view) following = view.scrollHeight - view.scrollTop - view.clientHeight < 100
    }

    async function loadEarlier() {
      const view = transcript.value
      const version = inbox.navigation
      if (!view || inbox.loadingOlder) return
      const { scrollHeight, scrollTop } = view
      await inbox.loadEarlier()
      await nextTick()
      if (version === inbox.navigation) view.scrollTop = scrollTop + view.scrollHeight - scrollHeight
    }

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
        <ScrollArea
          class="transcript"
          contentClass="transcript-content"
          viewportRef={transcript}
          viewportOnScroll={onScroll}
        >
          {(initialLoad || loadError) && (
            <LoadStatus
              label={props.openingConversation ? 'loadingConversation' : 'loading'}
              error={loadError}
              retry={props.starting ? props.retryStartup : inbox.refreshCurrent}
              retryWhileLoading={props.checkingSession}
            />
          )}
          {inbox.turnCursor && (
            <button class="quiet-button earlier" onClick={() => void loadEarlier()} disabled={inbox.loadingOlder}>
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
          <div class="messages" ref={messageList} aria-label={t('messages')}>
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
        </ScrollArea>
      )
    }
  },
})
