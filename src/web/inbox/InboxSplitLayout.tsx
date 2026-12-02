import { computed, defineComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { SlotsType, VNodeChild } from 'vue'
import { t } from '#/web/i18n/index.ts'
import { usePreferences } from '#/web/settings/preferences-store.ts'
import './inbox-split-layout.css'

const keyboardStep = 16

interface SidebarDrag {
  handle: HTMLElement
  pointerId: number
  startX: number
  startWidth: number
  width: number
}

export const InboxSplitLayout = defineComponent({
  name: 'InboxSplitLayout',
  props: { compact: Boolean, showChat: Boolean, starting: Boolean },
  slots: Object as SlotsType<{ sidebar: () => VNodeChild; chat: () => VNodeChild }>,
  setup(props, { slots }) {
    const preferences = usePreferences()
    const shell = ref<HTMLElement>()
    const sidebar = ref<HTMLElement>()
    const containerWidth = ref(window.innerWidth)
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    const minWidth = computed(() => Math.round(Math.min(14 * rem, containerWidth.value / 2)))
    const maxWidth = computed(() => Math.max(minWidth.value, Math.floor(containerWidth.value - 22 * rem)))
    const canResize = computed(() => !props.compact && !preferences.sidebarCollapsed)
    const drag = shallowRef<SidebarDrag | null>(null)
    let observer: ResizeObserver | undefined

    const width = computed(() => {
      const defaultWidth = Math.min(19 * rem, Math.max(15 * rem, containerWidth.value * 0.22))
      return clampWidth(drag.value?.width ?? preferences.sidebarWidth ?? defaultWidth)
    })

    function clampWidth(value: number) {
      return Math.min(maxWidth.value, Math.max(minWidth.value, Math.round(value)))
    }

    function clearDrag() {
      const current = drag.value
      if (!current) return
      drag.value = null
      if (current.handle.hasPointerCapture(current.pointerId)) {
        current.handle.releasePointerCapture(current.pointerId)
      }
    }

    function updateContainerWidth(value: number) {
      if (containerWidth.value === value) return
      clearDrag()
      containerWidth.value = value
    }

    function startDrag(event: PointerEvent) {
      if (!canResize.value || drag.value || !event.isPrimary || event.button !== 0) return
      const startWidth = width.value
      // Wait for the divider to reach its final position when the sidebar opens.
      if (sidebar.value?.clientWidth !== startWidth) return
      const handle = event.currentTarget as HTMLElement
      handle.setPointerCapture(event.pointerId)
      event.preventDefault()
      drag.value = { handle, pointerId: event.pointerId, startX: event.clientX, startWidth, width: startWidth }
    }

    function resizeFromPointer(event: PointerEvent, commit: boolean) {
      const current = drag.value
      if (!current || current.pointerId !== event.pointerId) return
      const nextWidth = clampWidth(current.startWidth + event.clientX - current.startX)
      if (!commit) {
        if (nextWidth !== current.width) drag.value = { ...current, width: nextWidth }
        return
      }
      if (nextWidth !== current.startWidth) preferences.sidebarWidth = nextWidth
      clearDrag()
    }

    function cancelDrag(event: PointerEvent) {
      if (drag.value?.pointerId === event.pointerId) clearDrag()
    }

    function resizeFromKeyboard(event: KeyboardEvent) {
      if (drag.value) return
      let requestedWidth: number
      switch (event.key) {
        case 'ArrowLeft': requestedWidth = width.value - keyboardStep; break
        case 'ArrowRight': requestedWidth = width.value + keyboardStep; break
        case 'Home': requestedWidth = minWidth.value; break
        case 'End': requestedWidth = maxWidth.value; break
        default: return
      }
      event.preventDefault()
      const nextWidth = clampWidth(requestedWidth)
      if (nextWidth !== width.value) preferences.sidebarWidth = nextWidth
    }

    onMounted(() => {
      if (!shell.value) return
      updateContainerWidth(shell.value.clientWidth)
      observer = new ResizeObserver(([entry]) => updateContainerWidth(entry.contentRect.width))
      observer.observe(shell.value)
    })
    watch(canResize, (enabled) => {
      if (!enabled) clearDrag()
    })
    onBeforeUnmount(() => {
      observer?.disconnect()
      clearDrag()
    })

    return () => (
      <main
        ref={shell}
        class={['shell relative grid h-dvh', props.starting && 'starting', props.showChat && 'show-chat', preferences.sidebarCollapsed && 'sidebar-collapsed']}
        style={{ '--sidebar-width': `${width.value}px` }}
      >
        <div ref={sidebar} class="sidebar-pane flex min-w-0 min-h-0 overflow-hidden" inert={props.compact ? props.showChat : preferences.sidebarCollapsed}>
          {slots.sidebar()}
        </div>
        {canResize.value && (
          <div
            class="sidebar-resize"
            role="separator"
            tabindex={0}
            aria-label={t('resizeSidebar')}
            aria-orientation="vertical"
            aria-controls="thread-sidebar"
            aria-valuemin={minWidth.value}
            aria-valuemax={maxWidth.value}
            aria-valuenow={width.value}
            data-dragging={drag.value ? '' : undefined}
            onPointerdown={startDrag}
            onPointermove={(event) => resizeFromPointer(event, false)}
            onPointerup={(event) => resizeFromPointer(event, true)}
            onPointercancel={cancelDrag}
            onLostpointercapture={cancelDrag}
            onKeydown={resizeFromKeyboard}
          />
        )}
        <section class="chat relative flex flex-col min-w-0 min-h-0 bg-canvas" aria-label={t('chat')} inert={props.compact && !props.showChat}>
          {slots.chat()}
        </section>
      </main>
    )
  },
})
