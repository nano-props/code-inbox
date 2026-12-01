import { injectScrollAreaRootContext, ScrollAreaCorner, ScrollAreaRoot, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaViewport } from 'reka-ui'
import { defineComponent } from 'vue'
import type { ComponentPublicInstance, FunctionalComponent, PropType, VNode, VNodeChild } from 'vue'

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

interface ScrollbarDrag {
  track: HTMLElement
  target: HTMLElement
  pointerId: number
  restore: () => void
}

// Reka changes selection on the document body, so tracks share one active drag
// to keep overlapping drags from restoring each other's styles.
let activeDrag: ScrollbarDrag | undefined

function dragFor(event: PointerEvent) {
  if (activeDrag?.track === event.currentTarget && activeDrag.pointerId === event.pointerId) return activeDrag
}

function finishDrag(drag: ScrollbarDrag) {
  if (activeDrag !== drag) return
  activeDrag = undefined
  drag.restore()
}

function cancelDrag(drag: ScrollbarDrag) {
  // Reka resets the thumb and track in their pointerup handlers.
  drag.target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: drag.pointerId }))
  finishDrag(drag)
}

function passVerticalWheel(event: WheelEvent) {
  // Skip Reka's horizontal wheel handler and let the browser scroll the ancestor.
  if (Math.abs(event.deltaY) >= Math.abs(event.deltaX)) event.stopImmediatePropagation()
}

const ScrollbarTrack = defineComponent({
  props: {
    orientation: { type: String as PropType<ScrollAxis>, required: true },
    passVerticalWheel: Boolean,
  },
  setup(props) {
    const area = injectScrollAreaRootContext()

    function startDrag(event: PointerEvent) {
      const { currentTarget: track, target } = event
      if (activeDrag || !event.isTrusted || event.button !== 0 || !(track instanceof HTMLElement) || !(target instanceof HTMLElement)) {
        event.stopImmediatePropagation()
        return
      }
      const body = track.ownerDocument.body.style
      const userSelect = body.webkitUserSelect
      const viewport = area.viewport.value
      const scrollBehavior = viewport?.style.scrollBehavior ?? ''
      activeDrag = {
        track,
        target,
        pointerId: event.pointerId,
        restore() {
          body.webkitUserSelect = userSelect
          if (viewport) viewport.style.scrollBehavior = scrollBehavior
        },
      }
    }

    function onDragMove(event: PointerEvent) {
      const drag = dragFor(event)
      if (drag && (event.pointerType !== 'mouse' || (event.buttons & 1) !== 0)) return
      event.stopImmediatePropagation()
      if (drag) cancelDrag(drag)
    }

    function onPointerUp(event: PointerEvent) {
      const drag = dragFor(event)
      if (!drag) return
      if (!event.isTrusted) event.stopPropagation()
      finishDrag(drag)
    }

    function onDragCancel(event: PointerEvent) {
      const drag = dragFor(event)
      if (drag) cancelDrag(drag)
    }

    return () => {
      const trackHandlers = {
        onPointerdownCapture: startDrag,
        onPointermoveCapture: onDragMove,
        onPointerupCapture: (event: PointerEvent) => {
          if (!dragFor(event)) event.stopImmediatePropagation()
        },
        onPointerup: onPointerUp,
        onPointercancel: onDragCancel,
        onLostpointercapture: onDragCancel,
        onVnodeBeforeUnmount: ({ el }: VNode) => {
          if (activeDrag?.track === el) finishDrag(activeDrag)
        },
        onWheelCapturePassive: props.orientation === 'horizontal' && props.passVerticalWheel ? passVerticalWheel : undefined,
      }
      return (
        <ScrollAreaScrollbar orientation={props.orientation} asChild>
          <div class="scroll-area-track z-1 flex p-[2px] touch-none select-none" {...trackHandlers}>
            <ScrollAreaThumb class="scroll-area-thumb flex-1 rounded-full bg-[color:color-mix(in_srgb,_var(--muted)_40%,_transparent)] [transition:background-color_var(--motion-fast)_var(--motion-ease)]" />
          </div>
        </ScrollAreaScrollbar>
      )
    }
  },
})

interface ScrollAreaProps {
  class?: string
  contentClass?: string
  orientation?: ScrollAxis | 'both'
  passVerticalWheel?: boolean
  viewportLabel?: string
  renderViewport?: RenderViewport
}

export const ScrollArea: FunctionalComponent<ScrollAreaProps> = (
  { class: className, contentClass, orientation = 'vertical', passVerticalWheel, viewportLabel, renderViewport },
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
      {scrollbars.map((axis) => (
        <ScrollbarTrack key={axis} orientation={axis} passVerticalWheel={passVerticalWheel} />
      ))}
      {orientation === 'both' && <ScrollAreaCorner />}
    </ScrollAreaRoot>
  )
}
ScrollArea.inheritAttrs = false
