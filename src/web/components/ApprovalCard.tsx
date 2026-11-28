import { defineComponent } from 'vue'
import type { PropType } from 'vue'
import type { Approval } from '../../shared/chat.ts'
import { t } from '../i18n/index.ts'
import { ScrollArea } from './ScrollArea.tsx'

const fileAction = { add: 'approvalAdd', update: 'approvalUpdate', delete: 'approvalDelete' } as const

export const ApprovalCard = defineComponent({
  props: { approval: { type: Object as PropType<Approval>, required: true } },
  emits: { decide: (_accept: boolean) => true },
  setup(props, { emit }) {
    return () => {
      const { approval } = props
      return (
        <div class="approval">
          <strong>{t(approval.kind)}</strong>
          {approval.reason && <p>{approval.reason}</p>}
          {approval.kind === 'runCommand' ? (
              <dl class="approval-details">
                <dt>{t('approvalWorkingDirectory')}</dt>
                <dd>{approval.cwd ? <code>{approval.cwd}</code> : t('approvalDetailsUnavailable')}</dd>
              </dl>
            ) : approval.grantRoot && (
              <dl class="approval-details">
                <dt>{t('approvalWritableRoot')}</dt>
                <dd><code>{approval.grantRoot}</code></dd>
              </dl>
            )}
          {approval.kind === 'runCommand' && approval.command && (
            <ScrollArea orientation="horizontal">
              <pre>{approval.command}</pre>
            </ScrollArea>
          )}
          {approval.kind === 'changeFiles' && (approval.changes?.length ? (
            <ScrollArea class="approval-files">
              <ul>
                {approval.changes.map(({ path, kind, movePath }) => (
                  <li key={path}>
                    {t(movePath ? 'approvalMove' : fileAction[kind])} <code>{path}</code>
                    {movePath && <> → <code>{movePath}</code></>}
                  </li>
                ))}
              </ul>
            </ScrollArea>
          ) : <p>{t('approvalFileListUnavailable')}</p>)}
          <div class="approval-actions">
            <button class="quiet-button" onClick={() => emit('decide', false)}>{t('decline')}</button>
            <button class="small-primary" onClick={() => emit('decide', true)}>{t('allowOnce')}</button>
          </div>
        </div>
      )
    }
  },
})
