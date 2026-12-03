import { ChevronRight, LoaderCircle } from '@lucide/vue'
import { computed, defineComponent, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { Approval, ApprovalOption } from '#/shared/threads.ts'
import { asError, displayError, t } from '#/web/i18n/index.ts'
import { FileChangeList } from '#/web/inbox/chat/FileChangeList.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { useInbox } from '#/web/inbox/inbox-store.ts'

const approvalRefreshDelayMs = 8_000

const optionLabels = {
  allow_once: 'allowOnce',
  allow_always: 'allowAlways',
  reject_once: 'decline',
  reject_always: 'rejectAlways',
} as const satisfies Record<ApprovalOption['kind'], string>

export const ApprovalCard = defineComponent({
  props: { approval: { type: Object as PropType<Approval>, required: true } },
  setup(props) {
    const inbox = useInbox()
    const error = ref<Error>()
    const decision = computed(() => inbox.approvalDecision(props.approval.id))
    const showRefresh = ref(false)

    watch(decision, (current, _, onCleanup) => {
      showRefresh.value = current?.phase === 'unconfirmed'
      if (current?.phase !== 'submitted') return

      const remaining = current.confirmedAt + approvalRefreshDelayMs - performance.now()
      if (remaining <= 0) {
        showRefresh.value = true
        return
      }

      const timer = setTimeout(() => { showRefresh.value = true }, remaining)
      onCleanup(() => clearTimeout(timer))
    }, { immediate: true })

    async function decide(optionId: string) {
      error.value = undefined
      try {
        await inbox.decideApproval(props.approval.id, optionId)
      } catch (cause) {
        error.value = asError(cause)
      }
    }

    return () => {
      const { approval } = props
      const current = decision.value
      const submitting = current?.phase === 'submitting'
      return (
        <div class="mb-2 rounded-panel border border-warning-border bg-warning-surface px-[0.65rem] py-[0.55rem] text-ui">
          <strong class="text-warning-text">{t(approval.kind)}</strong>
          {approval.kind === 'runCommand' ? (
            <details class="approval-disclosure min-w-0 mt-[0.4rem] border border-warning-border rounded-md bg-control">
              <summary class="flex list-none items-center gap-[0.35rem] rounded-[inherit] px-2 py-[0.35rem] font-semibold [&:hover]:bg-hover">
                <ChevronRight size={15} aria-hidden="true" />
                {t('approvalCommandDetails')}
              </summary>
              <ScrollArea class="approval-disclosure-scroll max-h-[min(32dvh,_12rem)] border-t border-t-line" contentClass="py-[0.4rem] px-[0.6rem] wrap-anywhere" viewportLabel={t('approvalCommandDetails')}>
                {approval.reason && <p class="my-[0.2rem] wrap-anywhere">{approval.reason}</p>}
                <dl class="approval-details m-0">
                  <dt class="font-semibold">{t('approvalWorkingDirectory')}</dt>
                  <dd class="m-0 wrap-anywhere">{approval.cwd ? <code>{approval.cwd}</code> : t('approvalDetailsUnavailable')}</dd>
                  <dt class="font-semibold">{t('approvalCommand')}</dt>
                  <dd class="m-0 wrap-anywhere">{approval.command ? <pre class="text-code leading-code whitespace-pre-wrap"><code>{approval.command}</code></pre> : t('approvalDetailsUnavailable')}</dd>
                </dl>
              </ScrollArea>
            </details>
          ) : approval.kind === 'changeFiles' ? (
            <>
              {approval.reason && <p class="my-[0.2rem] wrap-anywhere">{approval.reason}</p>}
              {approval.grantRoot && (
                <details class="approval-disclosure min-w-0 mt-[0.4rem] border border-warning-border rounded-md bg-control">
                  <summary class="flex list-none items-center gap-[0.35rem] rounded-[inherit] px-2 py-[0.35rem] font-semibold [&:hover]:bg-hover">
                    <ChevronRight size={15} aria-hidden="true" />
                    {t('approvalWritableRoot')}
                  </summary>
                  <ScrollArea class="approval-disclosure-scroll max-h-[min(32dvh,_12rem)] border-t border-t-line" contentClass="py-[0.4rem] px-[0.6rem] wrap-anywhere" viewportLabel={t('approvalWritableRoot')}>
                    <code>{approval.grantRoot}</code>
                  </ScrollArea>
                </details>
              )}
              {approval.changes?.length ? (
                <ScrollArea class="max-h-32">
                  <FileChangeList changes={approval.changes} />
                </ScrollArea>
              ) : <p class="my-[0.2rem] wrap-anywhere">{t('approvalFileListUnavailable')}</p>}
            </>
          ) : approval.reason && <p class="my-[0.2rem] wrap-anywhere">{approval.reason}</p>}
          {error.value && <p class="mt-[0.4rem] wrap-anywhere text-danger-text" role="alert">{displayError(error.value)}</p>}
          <p class={current && !submitting ? 'mt-[0.4rem] text-muted' : 'sr-only'} role="status">
            {current && t(submitting ? 'submittingApproval' : current.phase === 'submitted' ? 'approvalSubmitted' : 'approvalUnconfirmed')}
          </p>
          <div class="approval-actions mt-[0.4rem] flex flex-wrap justify-end gap-[0.35rem]">
            {showRefresh.value && (
              <button type="button" class="quiet-button" onClick={() => window.location.reload()}>
                {t('refreshPage')}
              </button>
            )}
            {approval.options.map(({ id, kind, label }) => {
              const action = t(optionLabels[kind])
              const pending = submitting && current.optionId === id
              return (
                <button
                  key={id}
                  type="button"
                  class={kind === 'allow_once' ? 'small-primary' : 'quiet-button'}
                  aria-busy={pending || undefined}
                  aria-disabled={pending || undefined}
                  disabled={Boolean(current) && !pending}
                  onClick={() => void decide(id)}
                >
                  {pending && <LoaderCircle class="me-1.5 flex-none motion-safe:animate-spin" size={14} aria-hidden="true" />}
                  {action}
                  {label && label.toLowerCase() !== action.toLowerCase() && <span class="ms-1 text-inbox-xs opacity-80">({label})</span>}
                </button>
              )
            })}
          </div>
        </div>
      )
    }
  },
})
