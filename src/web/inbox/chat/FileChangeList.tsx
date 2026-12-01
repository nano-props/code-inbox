import type { FileChange } from '#/shared/threads.ts'
import { t } from '#/web/i18n/index.ts'

const fileAction = { add: 'approvalAdd', update: 'approvalUpdate', delete: 'approvalDelete' } as const

export function FileChangeList({ changes }: { changes: readonly FileChange[] }) {
  return (
    <ul class="grid gap-[0.3rem]">
      {changes.map(({ path, kind, movePath }) => (
        <li class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-2" key={path}>
          <span class="min-w-[2em] px-1 rounded-[0.2rem] bg-muted-surface text-muted text-center">{t(movePath ? 'approvalMove' : fileAction[kind])}</span>
          <span class="min-w-0 wrap-anywhere text-ink">
            <code>{path}</code>
            {movePath && <> → <code>{movePath}</code></>}
          </span>
        </li>
      ))}
    </ul>
  )
}
