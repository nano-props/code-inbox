import { CircleAlert, X } from '@lucide/vue'
import { defineComponent } from 'vue'
import { ApprovalCard } from '#/web/inbox/chat/ApprovalCard.tsx'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { displayError, t } from '#/web/i18n/index.ts'

export const ComposerNotices = defineComponent({
  setup() {
    const inbox = useInbox()

    return () => {
      const delivery = inbox.deliveryPhase
      const showDelivery = delivery && delivery !== 'sending' && !inbox.showArchived
      const deliveryMessage = delivery === 'missing' ? 'messageReceiptMissing'
        : delivery === 'unverifiable' ? 'messageReceiptUnverifiable'
          : delivery === 'checking' ? 'checkingDelivery' : 'messageDeliveryUnknown'
      if (!inbox.live.approvals.length && !inbox.error && !showDelivery) return null
      return <ScrollArea class="max-h-[min(22rem,40dvh)]">
        {inbox.live.approvals.map((approval) => (
          <ApprovalCard key={`${inbox.navigation}:${approval.id}`} approval={approval} />
        ))}
        {showDelivery && (
          <div class="mb-2 rounded-panel border border-warning-border bg-warning-surface px-[0.55rem] py-[0.4rem] text-ui">
            <p class="m-0" role="status">{t(deliveryMessage)}</p>
            <div class="mt-1 flex flex-wrap justify-end gap-1">
              <button type="button" class="quiet-button" disabled={!inbox.canCheckDelivery} onClick={() => void inbox.checkDelivery()}>
                {t('checkDelivery')}
              </button>
              {(delivery === 'missing' || delivery === 'unverifiable') && (
                <>
                  <button type="button" class="quiet-button" disabled={!inbox.canKeepDraft} onClick={inbox.keepDraft}>
                    {t('keepDraft')}
                  </button>
                  <button type="button" class="quiet-button" disabled={!inbox.canResend} onClick={() => void inbox.sendOriginalAgain()}>
                    {t('sendOriginalAgain')}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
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
    }
  },
})
