import { File, X } from '@lucide/vue'
import type { FunctionalComponent } from 'vue'
import { t } from '#/web/i18n/index.ts'

export const AttachmentChips: FunctionalComponent<{ names: readonly string[]; onRemove?: (index: number) => void }> = (
  { names, onRemove },
) => (
  <ul class="flex min-w-0 flex-wrap gap-[0.3rem] not-last:mb-1" aria-label={t('attachments')}>
    {names.map((name, index) => (
      <li class="flex items-center min-w-0 max-w-full gap-[0.3rem] py-[0.2rem] px-[0.35rem] border border-line/80 rounded-md bg-muted-surface/35 text-ink text-inbox-sm" key={index}>
        <File class="flex-none" size={14} aria-hidden="true" />
        <span class="truncate" title={name}>{name}</span>
        {onRemove && (
          <button type="button" class="grid min-h-6 min-w-6 flex-none place-items-center rounded-sm text-muted [&:hover]:bg-hover" aria-label={t('removeAttachment', { name })} onClick={() => onRemove(index)}>
            <X class="flex-none" size={14} aria-hidden="true" />
          </button>
        )}
      </li>
    ))}
  </ul>
)
