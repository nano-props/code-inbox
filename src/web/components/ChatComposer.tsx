import { displayError, t } from '../i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import { ArrowUp, CircleAlert, Square, X } from '@lucide/vue'
import { useInbox } from '../stores/inbox.ts'
import { ScrollArea } from './ScrollArea.tsx'

export const ChatComposer = defineComponent({
  setup() {
    const inbox = useInbox()
    const composer = ref<HTMLTextAreaElement>()

    watch([() => inbox.navigation, () => inbox.activeWorkspaceId], async ([, workspaceId], [, previousWorkspaceId]) => {
      if (inbox.selectedId || workspaceId !== previousWorkspaceId) return
      await nextTick()
      composer.value?.focus()
    })

    return () => (
      <div class="composer-zone">
        {inbox.live.approvals.map((approval) => (
          <div class="approval" key={approval.id}>
            <strong>{approval.kind ? t(approval.kind) : approval.title}</strong>
            {approval.reason && <p>{approval.reason}</p>}
            {approval.command && (
              <ScrollArea orientation="horizontal">
                <pre>{approval.command}</pre>
              </ScrollArea>
            )}
            <div class="approval-actions">
              <button class="quiet-button" onClick={() => void inbox.decide(approval.id, false)}>
                {t('decline')}
              </button>
              <button class="small-primary" onClick={() => void inbox.decide(approval.id, true)}>
                {t('allowOnce')}
              </button>
            </div>
          </div>
        ))}
        {inbox.error && (
          <div class="error" role="alert">
            <CircleAlert size={16} />
            <span>{displayError(inbox.error)}</span>
            <button class="icon-button" aria-label={t('dismissError')} onClick={() => (inbox.error = null)}>
              <X size={15} />
            </button>
          </div>
        )}
        <form
          class="composer"
          v-show={Boolean(inbox.activeWorkspaceId) && !inbox.showArchived}
          onSubmit={(event) => {
            event.preventDefault()
            void inbox.send()
          }}
        >
          <textarea
            ref={composer}
            rows={2}
            maxlength={32000}
            aria-label={t('messageCodex')}
            placeholder={t('messagePlaceholder')}
            value={inbox.draft}
            onInput={(event) => (inbox.draft = (event.target as HTMLTextAreaElement).value)}
            onKeydown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
                event.preventDefault()
                void inbox.send()
              }
            }}
          />
          {inbox.active ? (
            <button
              class="send-button stop"
              type="button"
              aria-label={t('stopReply')}
              title={t('stopReply')}
              onClick={() => void inbox.interrupt()}
            >
              <Square size={15} fill="currentColor" />
            </button>
          ) : (
            <button
              class="send-button"
              type="submit"
              aria-label={t('sendMessage')}
              title={t('sendMessage')}
              disabled={!inbox.activeWorkspaceId || !inbox.draft.trim() || inbox.loading || inbox.sending}
            >
              <ArrowUp size={20} />
            </button>
          )}
        </form>
      </div>
    )
  },
})
