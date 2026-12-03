import { LoaderCircle } from '@lucide/vue'
import { defineComponent, shallowRef, Transition, watch } from 'vue'
import type { FunctionalComponent, PropType } from 'vue'

const showDelay = 180
const minimumVisibleTime = 200

export interface ChatNotice {
  placement: 'initial' | 'center' | 'docked' | 'floating'
  label: string
  tone?: 'error' | 'warning'
  actions?: { label: string; run: () => unknown; busy: boolean }[]
}

const centeredClass = 'max-h-full max-w-[min(100%,24rem)] flex-col gap-y-1 overflow-hidden text-center text-ui'
const noticePanelClass = 'min-h-11 max-h-full max-w-full rounded-panel border border-line bg-raised px-4 py-0.5 text-ui leading-tight shadow-inbox-md'
const placementClass: Record<ChatNotice['placement'], string> = {
  initial: `${noticePanelClass} delayed-loading`,
  center: `${centeredClass} rounded-panel bg-canvas px-4 py-2`,
  docked: 'min-h-8 max-w-full flex-wrap gap-y-0.5 text-inbox-sm',
  floating: `${noticePanelClass} overflow-y-auto`,
}

export const ChatNoticeContent: FunctionalComponent<{ notice: ChatNotice }> = ({ notice }) => (
  <div class={[
    'flex min-w-0 items-center justify-center gap-x-2 text-muted',
    placementClass[notice.placement],
    (notice.placement === 'initial' || (notice.placement === 'floating' && !notice.actions)) && 'w-56',
    notice.actions && notice.placement !== 'floating' && 'pointer-events-auto',
  ]}>
    <p
      class="flex min-h-0 min-w-0 items-center gap-2 overflow-y-auto wrap-anywhere"
      role={notice.tone === 'error' ? 'alert' : notice.placement === 'floating' ? undefined : 'status'}
      aria-hidden={(notice.placement === 'floating' && notice.tone !== 'error') || undefined}
    >
      {notice.tone
        ? <span class={['size-1.5 shrink-0 rounded-full', notice.tone === 'error' ? 'bg-danger-text' : 'bg-warning-text']} aria-hidden="true" />
        : <LoaderCircle class="size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />}
      <span>{notice.label}</span>
    </p>
    {notice.actions?.map(action => (
      <button
        key={action.label}
        class={['quiet-button shrink-0 font-medium text-ink', notice.placement === 'floating' && 'pointer-events-auto']}
        type="button"
        aria-disabled={action.busy || undefined}
        aria-busy={action.busy || undefined}
        onClick={() => {
          if (!action.busy) action.run()
        }}
      >{action.label}</button>
    ))}
  </div>
)

export const FloatingChatNotice = defineComponent({
  props: { notice: Object as PropType<ChatNotice> },
  setup(props) {
    const shown = shallowRef<ChatNotice>()
    let shownAt = 0

    watch(() => props.notice, (notice, _, onCleanup) => {
      if (notice && (shown.value || notice.actions)) {
        shown.value = notice
        return
      }
      if (!notice && shown.value?.actions) {
        shown.value = undefined
        return
      }
      if (!notice && !shown.value) return
      const delay = notice ? showDelay : Math.max(0, minimumVisibleTime - (performance.now() - shownAt))
      const timer = window.setTimeout(() => {
        if (notice) shownAt = performance.now()
        shown.value = notice
      }, delay)
      onCleanup(() => window.clearTimeout(timer))
    }, { immediate: true })

    return () => (
      <>
        <span class="sr-only" role="status">{shown.value?.tone !== 'error' && shown.value?.label}</span>
        <div
          class="pointer-events-none absolute inset-2 z-2 flex items-end justify-center"
          inert={!props.notice}
        >
          <Transition leaveActiveClass="transition-opacity duration-(--motion-fast) ease-in" leaveToClass="opacity-0">
            {shown.value && <ChatNoticeContent notice={shown.value} />}
          </Transition>
        </div>
      </>
    )
  },
})
