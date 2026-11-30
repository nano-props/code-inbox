import { injectScrollAreaRootContext, ScrollAreaCorner, ScrollAreaRoot, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaViewport } from 'reka-ui'
import { defineComponent } from 'vue'
import type { ComponentPublicInstance, FunctionalComponent, PropType, VNodeChild } from 'vue'

type ElementRef = (value: Element | ComponentPublicInstance | null) => void
type RenderViewport = (refs: { viewport: ElementRef; content: ElementRef }) => VNodeChild
type ScrollAxis = 'vertical' | 'horizontal'

// Some components already own their scrolling element.
const RegisteredViewport = defineComponent({
  props: { renderViewport: { type: Function as PropType<RenderViewport>, required: true } },
  setup(props) {
    const area = injectScrollAreaRootContext()
    const viewport: ElementRef = (value) => {
      const element = value && '$el' in value ? value.$el : value
      area.onViewportChange(element instanceof HTMLElement ? element : null)
    }
    const content: ElementRef = (value) => {
      const element = value && '$el' in value ? value.$el : value
      if (element instanceof HTMLElement) area.onContentChange(element)
    }
    return () => props.renderViewport({ viewport, content })
  },
})

let draggingScrollbar = false

const ScrollbarTrack = defineComponent({
  props: { orientation: { type: String as PropType<ScrollAxis>, required: true } },
  setup(props) {
    const area = injectScrollAreaRootContext()
    let drag: { pointerId: number; target: HTMLElement; restore: () => void } | undefined

    function startDrag(event: PointerEvent) {
      const target = event.target
      // Reka changes a body-wide setting, so only one scrollbar can own it at a time.
      if (event.button !== 0 || draggingScrollbar || !(target instanceof HTMLElement)) {
        event.stopImmediatePropagation()
        return
      }
      const body = document.body.style
      const userSelect = body.webkitUserSelect
      const viewport = area.viewport.value
      const scrollBehavior = viewport?.style.scrollBehavior ?? ''
      draggingScrollbar = true
      drag = {
        pointerId: event.pointerId,
        target,
        restore() {
          body.webkitUserSelect = userSelect
          if (viewport) viewport.style.scrollBehavior = scrollBehavior
        },
      }
    }

    function filterDragEvent(event: PointerEvent) {
      if (drag?.pointerId !== event.pointerId) event.stopImmediatePropagation()
    }

    function finishDrag(event?: PointerEvent) {
      if (!drag || (event && drag.pointerId !== event.pointerId)) return
      if (event && !event.isTrusted) event.stopPropagation()
      drag.restore()
      drag = undefined
      draggingScrollbar = false
    }

    function cancelDrag(event: PointerEvent) {
      if (!drag || drag.pointerId !== event.pointerId) return
      // Release at the original target so Reka clears both the thumb offset and track drag state.
      drag.target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: event.pointerId }))
      finishDrag()
    }

    const trackHandlers = {
      onPointerdownCapture: startDrag,
      onPointermoveCapture: filterDragEvent,
      onPointerupCapture: filterDragEvent,
      onPointerup: finishDrag,
      onPointercancel: cancelDrag,
      onLostpointercapture: cancelDrag,
      onVnodeBeforeUnmount: () => finishDrag(),
    }
    return () => (
      <ScrollAreaScrollbar orientation={props.orientation} asChild>
        <div class="scroll-area-track" {...trackHandlers}>
          <ScrollAreaThumb class="scroll-area-thumb" />
        </div>
      </ScrollAreaScrollbar>
    )
  },
})

interface ScrollAreaProps {
  class?: string
  contentClass?: string
  orientation?: ScrollAxis | 'both'
  viewportLabel?: string
  renderViewport?: RenderViewport
}

export const ScrollArea: FunctionalComponent<ScrollAreaProps> = (
  { class: className, contentClass, orientation = 'vertical', viewportLabel, renderViewport },
  { slots },
) => {
  const scrollbars = orientation === 'both' ? ['vertical', 'horizontal'] as const : [orientation]
  const viewportAttrs = viewportLabel ? { role: 'region', 'aria-label': viewportLabel } : {}
  return (
    <ScrollAreaRoot class={['scroll-area', className]} type="auto">
      {renderViewport ? <RegisteredViewport renderViewport={renderViewport} /> : (
        <ScrollAreaViewport class="scroll-area-viewport" {...viewportAttrs} asChild>
          <div class={contentClass}>{slots.default?.()}</div>
        </ScrollAreaViewport>
      )}
      {scrollbars.map((axis) => <ScrollbarTrack key={axis} orientation={axis} />)}
      {orientation === 'both' && <ScrollAreaCorner />}
    </ScrollAreaRoot>
  )
}
ScrollArea.inheritAttrs = false
