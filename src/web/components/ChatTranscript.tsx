import { t } from '../i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import { MessageCircle, Terminal } from '@lucide/vue'
import type { Message } from '../../shared/chat.ts'
import { useInbox } from '../stores/inbox.ts'
import { AttachmentChips } from './AttachmentChips.tsx'
import { MessageBody } from './MessageBody.tsx'
import { ScrollArea } from './ScrollArea.tsx'
import { TurnProgress } from './TurnProgress.tsx'

function renderMessage(message: Message) {
  return (
    <article
      class={['message', message.role]}
      key={message.id}
      aria-label={message.role === 'user' ? t('you') : 'Codex'}
    >
      {message.role === 'assistant' && <span class="avatar"><Terminal size={17} aria-hidden="true" /></span>}
      <div class="bubble">
        {!!message.attachments?.length && <AttachmentChips names={message.attachments} />}
        {message.text && <MessageBody message={message} />}
      </div>
    </article>
  )
}

export const ChatTranscript = defineComponent({
  setup() {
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
      () => inbox.loading,
      (loading) => {
        if (!loading) void scrollDown()
      },
    )
    watch(
      () => inbox.pendingMessage,
      (message) => {
        if (message) void scrollDown()
      },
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
      const pending = inbox.pendingMessage
      const pendingTurnId = liveTurn?.id !== pending?.previousTurnId ? liveTurn?.id : undefined
      const showPending = pending && (!pendingTurnId || !liveTurn?.messages.some((message) => message.role === 'user'))
      const pendingBubble = showPending && (
        <article class="message user pending" aria-label={t('sending')}>
          <div class="bubble">
            {pending.attachments.length > 0 && <AttachmentChips names={pending.attachments} />}
            {pending.text}
          </div>
        </article>
      )
      const hasContent = inbox.allTurns.some((turn) =>
        turn.activity || turn.error || turn.messages.some((message) => message.text || message.attachments?.length),
      )
      return (
        <ScrollArea
          class="transcript"
          contentClass="transcript-content"
          viewportRef={transcript}
          viewportOnScroll={onScroll}
        >
          {inbox.loading ? (
            <p class="loading" role="status">
              {t('loadingConversation')}
            </p>
          ) : (
            <>
              {inbox.turnCursor && (
                <button class="quiet-button earlier" onClick={() => void loadEarlier()} disabled={inbox.loadingOlder}>
                  {inbox.loadingOlder ? t('loading') : t('loadEarlier')}
                </button>
              )}
              {!hasContent && !showPending && !inbox.active && (
                <div class="empty-chat">
                  <div class="empty-icon">
                    <MessageCircle size={24} stroke-width={1.6} />
                  </div>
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
                  const messages = turn.messages.filter((message) => message.text || message.attachments?.length)
                  const assistant = messages.findIndex((message) => message.role === 'assistant')
                  const boundary = assistant === -1 ? messages.length : assistant
                  if (!messages.length && !turn.activity && !turn.error && !isLive) return null
                  return (
                    <div class="transcript-turn" key={turn.id}>
                      {turn.id === pendingTurnId && pendingBubble}
                      {messages.slice(0, boundary).map(renderMessage)}
                      <TurnProgress
                        turn={turn}
                        awaitingApproval={isLive && inbox.live.approvals.length > 0}
                        offline={inbox.connection === 'offline'}
                      />
                      {messages.slice(boundary).map(renderMessage)}
                      {turn.error && <p role={isLive ? 'alert' : undefined} class="turn-error">{turn.error}</p>}
                    </div>
                  )
                })}
                {!pendingTurnId && pendingBubble}
              </div>
            </>
          )}
        </ScrollArea>
      )
    }
  },
})
