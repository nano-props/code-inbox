import { File, X } from '@lucide/vue'
import type { FunctionalComponent } from 'vue'
import { t } from '#/web/i18n/index.ts'

export const AttachmentChips: FunctionalComponent<{ names: readonly string[]; onRemove?: (index: number) => void }> = (
  { names, onRemove },
) => (
  <ul class="attachment-chips" aria-label={t('attachments')}>
    {names.map((name, index) => (
      <li class="attachment-chip" key={index}>
        <File size={14} aria-hidden="true" />
        <span title={name}>{name}</span>
        {onRemove && (
          <button type="button" class="attachment-remove" aria-label={t('removeAttachment', { name })} onClick={() => onRemove(index)}>
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </li>
    ))}
  </ul>
)
