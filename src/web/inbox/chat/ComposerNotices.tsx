import { CircleAlert, X } from '@lucide/vue'
import { defineComponent } from 'vue'
import { ApprovalCard } from '#/web/inbox/chat/ApprovalCard.tsx'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { displayError, t } from '#/web/i18n/index.ts'

export const ComposerNotices = defineComponent({
  setup() {
    const inbox = useInbox()

    return () => inbox.live.approvals.length || inbox.error ? (
      <ScrollArea class="max-h-[min(22rem,40dvh)]">
        {inbox.live.approvals.map((approval) => (
          <ApprovalCard key={`${inbox.navigation}:${approval.id}`} approval={approval} />
        ))}
        {inbox.error && (
          <div class="mb-2 flex items-center gap-[0.4rem] rounded-panel border border-danger-border bg-danger-surface px-[0.65rem] py-[0.55rem] text-ui text-danger-text" role="alert">
            <CircleAlert class="flex-none" size={16} />
            <span class="flex-1 wrap-anywhere">{displayError(inbox.error)}</span>
            <button class="icon-button size-[1.55rem]" aria-label={t('dismissError')} onClick={() => (inbox.error = null)}>
              <X size={15} />
            </button>
          </div>
        )}
      </ScrollArea>
    ) : null
  },
})
