import { t } from '../i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import { LoaderCircle, MessageCircle, Terminal } from '@lucide/vue'
import { useInbox } from '../stores/inbox.ts'
import { MessageBody } from './MessageBody.tsx'
import { ScrollArea } from './ScrollArea.tsx'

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
      (text) => {
        if (text) void scrollDown()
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

    return () => (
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
            {!inbox.messages.length && !inbox.pendingMessage && !inbox.active && (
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
              {inbox.messages.map((message) => (
                <article
                  class={['message', message.role]}
                  key={message.id}
                  aria-label={message.role === 'user' ? t('you') : 'Codex'}
                >
                  {message.role === 'assistant' && (
                    <span class="avatar">
                      <Terminal size={17} />
                    </span>
                  )}
                  <div class="bubble">
                    <MessageBody message={message} />
                  </div>
                </article>
              ))}
              {inbox.pendingMessage &&
                !inbox.messages.some((message) =>
                  inbox.live.turn?.messages.some(
                    (entry) => entry.id === message.id && entry.role === 'user' && entry.text === inbox.pendingMessage,
                  ),
                ) && (
                  <article class="message user pending" aria-label={t('sending')}>
                    <div class="bubble">{inbox.pendingMessage}</div>
                  </article>
                )}
              {inbox.active && (
                <p class="working" role="status">
                  <LoaderCircle size={14} /> {t('working')}
                </p>
              )}
              {inbox.live.turn?.error && (
                <p role="alert" class="turn-error">
                  {inbox.live.turn.error}
                </p>
              )}
            </div>
          </>
        )}
      </ScrollArea>
    )
  },
})
