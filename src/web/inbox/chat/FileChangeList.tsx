import type { FileChange } from '#/shared/threads.ts'
import { t } from '#/web/i18n/index.ts'

const fileAction = { add: 'approvalAdd', update: 'approvalUpdate', delete: 'approvalDelete' } as const

export function FileChangeList({ changes }: { changes: readonly FileChange[] }) {
  return (
    <ul class="file-change-list">
      {changes.map(({ path, kind, movePath }) => (
        <li key={path}>
          <span class="file-change-kind">{t(movePath ? 'approvalMove' : fileAction[kind])}</span>
          <span class="file-change-path">
            <code>{path}</code>
            {movePath && <> → <code>{movePath}</code></>}
          </span>
        </li>
      ))}
    </ul>
  )
}
