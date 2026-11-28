import { defineComponent, nextTick, ref, watch } from 'vue'
import { LoaderCircle, MessageCircle, Terminal } from '@lucide/vue'
import { useInbox } from '../stores/inbox.ts'
import { MessageBody } from './MessageBody.tsx'

export const ChatTranscript = defineComponent({
  setup() {
    const inbox = useInbox()
    const transcript = ref<HTMLElement>()

    async function scrollDown() {
      await nextTick()
      const view = transcript.value
      if (view) view.scrollTop = view.scrollHeight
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
    watch(
      () => inbox.messages,
      () => {
        const view = transcript.value
        if (!inbox.loadingOlder && view && view.scrollHeight - view.scrollTop - view.clientHeight < 100)
          void scrollDown()
      },
    )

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
      <div class="transcript" ref={transcript}>
        {inbox.loading ? (
          <p class="loading" role="status">
            Loading conversation…
          </p>
        ) : (
          <>
            {inbox.turnCursor && (
              <button class="quiet-button earlier" onClick={() => void loadEarlier()} disabled={inbox.loadingOlder}>
                {inbox.loadingOlder ? 'Loading…' : 'Load earlier messages'}
              </button>
            )}
            {!inbox.messages.length && !inbox.pendingMessage && !inbox.active && (
              <div class="empty-chat">
                <div class="empty-icon">
                  <MessageCircle size={24} stroke-width={1.6} />
                </div>
                <h2>Start a conversation</h2>
                <p>Send a message to Codex to work in this workspace.</p>
              </div>
            )}
            <div class="messages" aria-label="Messages">
              {inbox.messages.map((message) => (
                <article
                  class={['message', message.role]}
                  key={message.id}
                  aria-label={message.role === 'user' ? 'You' : 'Codex'}
                >
                  {message.role === 'assistant' && (
                    <span class="avatar">
                      <Terminal size={17} />
                    </span>
                  )}
                  <div class="bubble">
                    <MessageBody text={message.text} />
                  </div>
                </article>
              ))}
              {inbox.pendingMessage &&
                !inbox.messages.some((message) =>
                  inbox.live.turn?.messages.some(
                    (entry) => entry.id === message.id && entry.role === 'user' && entry.text === inbox.pendingMessage,
                  ),
                ) && (
                  <article class="message user pending" aria-label="Sending">
                    <div class="bubble">{inbox.pendingMessage}</div>
                  </article>
                )}
              {inbox.active && (
                <p class="working" role="status">
                  <LoaderCircle size={14} /> Codex is working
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
      </div>
    )
  },
})
