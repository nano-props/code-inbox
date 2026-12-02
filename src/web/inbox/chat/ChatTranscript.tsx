import { LoaderCircle } from '@lucide/vue'
import { t } from '#/web/i18n/index.ts'
import { defineComponent, watch } from 'vue'
import type { PropType } from 'vue'
import type { Message } from '#/shared/threads.ts'
import inboxIcon from '#/web/inbox-icon.svg?no-inline'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { AttachmentChips } from '#/web/inbox/chat/AttachmentChips.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { MessageBody, prepareReplies } from '#/web/inbox/chat/MessageBody.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { useTranscriptScroll } from '#/web/inbox/chat/useTranscriptScroll.ts'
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

const stopReasonLabels = {
  refusal: 'agentRefused',
  max_tokens: 'agentTokenLimit',
  max_turn_requests: 'agentRequestLimit',
} as const

export const ChatTranscript = defineComponent({
  props: {
    starting: Boolean,
    startupError: { type: Error as PropType<Error | null>, default: null },
    retryStartup: Function as PropType<() => unknown>,
    openingThread: Boolean,
  },
  setup(props) {
    const inbox = useInbox()
    const { transcript, content, messageList, earlierButton, onScroll } = useTranscriptScroll(inbox)
    watch(
      () => Boolean(inbox.selectedThreadId || inbox.outgoingMessage),
      (hasConversation) => {
        if (hasConversation) prepareReplies()
      },
      { immediate: true },
    )

    return () => {
      const liveTurn = inbox.live.turn
      const outgoing = inbox.outgoingMessage
      const outgoingBubble = outgoing && renderMessage(outgoing.message, outgoing.sending)
      const hasMessage = (message: Message) => Boolean(message.text || message.attachments?.length)
      const hasContent = outgoing || inbox.active || inbox.allTurns.some((turn) =>
        turn.activity || turn.error || turn.stopReason || turn.messages.some(hasMessage),
      )
      const { awaitingThreadSync } = inbox
      const initialLoad = props.starting || (!awaitingThreadSync && !hasContent && inbox.loadingThreadHistory)
      const loadError = props.startupError ?? (awaitingThreadSync ? null : inbox.threadHistoryError)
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
                />
              )}
              {inbox.turnCursor && (
                <button
                  ref={earlierButton}
                  class="quiet-button self-center mb-4"
                  type="button"
                  aria-disabled={inbox.loadingEarlierTurns || undefined}
                  aria-busy={inbox.loadingEarlierTurns || undefined}
                  onClick={() => void inbox.loadEarlierTurns()}
                >
                  {inbox.loadingEarlierTurns && <LoaderCircle class="flex-none motion-safe:animate-spin" size={14} aria-hidden="true" />}
                  {t('loadEarlier')}
                </button>
              )}
              {!initialLoad && !awaitingThreadSync && !loadError && !hasContent && (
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
                  const messages = turn.messages.filter(hasMessage)
                  const assistant = messages.findIndex((message) => message.role === 'assistant')
                  const inTurn = outgoing?.turnId === turn.id
                  const boundary = assistant === -1 ? messages.length : assistant
                  const error = turn.stopReason ? t(stopReasonLabels[turn.stopReason]) : turn.error
                  if (!messages.length && !turn.activity && !error && !isLive && !inTurn) return null
                  return (
                    <div class="grid min-w-0 gap-[0.65rem]" key={turn.id}>
                      {inTurn && outgoingBubble}
                      {messages.slice(0, boundary).map((message) => renderMessage(message))}
                      <TurnProgress
                        turn={turn}
                        awaitingApproval={isLive && inbox.live.approvals.length > 0}
                        offline={inbox.connection !== 'online'}
                      />
                      {messages.slice(boundary).map((message) => renderMessage(message))}
                      {error && <p role={isLive ? 'alert' : undefined} class="text-danger-text wrap-anywhere">{error}</p>}
                    </div>
                  )
                })}
                {!outgoing?.turnId && outgoingBubble}
              </div>
            </div>
          </div>
        )} />
      )
    }
  },
})
