import { ChevronRight } from '@lucide/vue'
import { defineComponent } from 'vue'
import type { PropType } from 'vue'
import type { Approval } from '#/shared/threads.ts'
import { t } from '#/web/i18n/index.ts'
import { FileChangeList } from '#/web/inbox/chat/FileChangeList.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

export const ApprovalCard = defineComponent({
  props: { approval: { type: Object as PropType<Approval>, required: true } },
  emits: { decide: (_accept: boolean) => true },
  setup(props, { emit }) {
    return () => {
      const { approval } = props
      return (
        <div class="approval">
          <strong>{t(approval.kind)}</strong>
          {approval.kind === 'runCommand' ? (
            <details class="approval-disclosure">
              <summary>
                <ChevronRight size={15} aria-hidden="true" />
                {t('approvalCommandDetails')}
              </summary>
              <ScrollArea class="approval-disclosure-scroll" contentClass="approval-disclosure-body" viewportLabel={t('approvalCommandDetails')}>
                {approval.reason && <p>{approval.reason}</p>}
                <dl class="approval-details">
                  <dt>{t('approvalWorkingDirectory')}</dt>
                  <dd>{approval.cwd ? <code>{approval.cwd}</code> : t('approvalDetailsUnavailable')}</dd>
                  <dt>{t('approvalCommand')}</dt>
                  <dd>{approval.command ? <pre><code>{approval.command}</code></pre> : t('approvalDetailsUnavailable')}</dd>
                </dl>
              </ScrollArea>
            </details>
          ) : (
            <>
              {approval.reason && <p>{approval.reason}</p>}
              {approval.grantRoot && (
                <details class="approval-disclosure">
                  <summary>
                    <ChevronRight size={15} aria-hidden="true" />
                    {t('approvalWritableRoot')}
                  </summary>
                  <ScrollArea class="approval-disclosure-scroll" contentClass="approval-disclosure-body" viewportLabel={t('approvalWritableRoot')}>
                    <code>{approval.grantRoot}</code>
                  </ScrollArea>
                </details>
              )}
              {approval.changes?.length ? (
                <ScrollArea class="approval-files">
                  <FileChangeList changes={approval.changes} />
                </ScrollArea>
              ) : <p>{t('approvalFileListUnavailable')}</p>}
            </>
          )}
          <div class="approval-actions">
            <button class="quiet-button" onClick={() => emit('decide', false)}>{t('decline')}</button>
            <button class="small-primary" onClick={() => emit('decide', true)}>{t('allowOnce')}</button>
          </div>
        </div>
      )
    }
  },
})
