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
    busy: Boolean,
  },
  setup: (props) => () => (
    <div class={[
      'load-status grid self-center justify-items-center gap-[0.4rem] text-center text-ui wrap-anywhere',
      props.error ? 'text-danger-text' : 'text-muted',
      !props.error && !props.busy && 'delayed-loading',
    ]}>
      {props.error
        ? <p role="alert">{displayError(props.error)}</p>
        : <p role="status">{t(props.label)}</p>}
      {props.retry && (props.error || props.busy) && (
        <button
          class="quiet-button"
          type="button"
          aria-disabled={props.busy || undefined}
          aria-busy={props.busy || undefined}
          onClick={() => { if (!props.busy) props.retry?.() }}
        >
          <RotateCw size={15} aria-hidden="true" /> {t('retry')}
        </button>
      )}
    </div>
  ),
})
