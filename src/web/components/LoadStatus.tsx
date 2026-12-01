import { RotateCw } from '@lucide/vue'
import { defineComponent } from 'vue'
import type { PropType } from 'vue'
import { displayError, t } from '#/web/i18n/index.ts'
import type { MessageKey } from '#/web/i18n/en.ts'

export const LoadStatus = defineComponent({
  props: {
    label: { type: String as PropType<MessageKey>, default: 'loading' },
    error: { type: Error as PropType<Error | null>, default: null },
    retry: Function as PropType<() => unknown>,
    retryWhileLoading: Boolean,
  },
  setup: (props) => () => (
    <div class={[
      'load-status self-center text-center text-ui',
      props.error ? 'grid justify-items-center gap-[0.4rem] text-danger-text wrap-anywhere' : 'loading text-muted',
    ]}>
      {props.error
        ? <p role="alert">{displayError(props.error)}</p>
        : <p role="status">{t(props.label)}</p>}
      {props.retry && (props.error || props.retryWhileLoading) && (
        <button class="quiet-button" type="button" onClick={() => props.retry?.()}>
          <RotateCw size={15} aria-hidden="true" /> {t('retry')}
        </button>
      )}
    </div>
  ),
})
