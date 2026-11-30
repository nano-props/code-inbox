import { injectScrollAreaRootContext, ScrollAreaRoot, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaViewport } from 'reka-ui'
import { defineComponent } from 'vue'
import type { ComponentPublicInstance, FunctionalComponent, PropType, VNodeChild } from 'vue'

type ElementRef = (value: Element | ComponentPublicInstance | null) => void
type RenderViewport = (refs: { viewport: ElementRef; content: ElementRef }) => VNodeChild

// Textareas and select menus already own their scrolling element.
const RegisteredViewport = defineComponent({
  props: { renderViewport: { type: Function as PropType<RenderViewport>, required: true } },
  setup(props) {
    const area = injectScrollAreaRootContext()
    const viewport: ElementRef = (value) => {
      const element = value && '$el' in value ? value.$el : value
      area.onViewportChange(element instanceof HTMLElement ? element : null)
    }
    const content: ElementRef = (value) => {
      if (value instanceof HTMLElement) area.onContentChange(value)
    }
    return () => props.renderViewport({ viewport, content })
  },
})

interface ScrollAreaProps {
  class?: string
  contentClass?: string
  orientation?: 'vertical' | 'horizontal'
  renderViewport?: RenderViewport
}

export const ScrollArea: FunctionalComponent<ScrollAreaProps> = (
  { class: className, contentClass, orientation = 'vertical', renderViewport },
  { slots },
) => {
  return (
    <ScrollAreaRoot class={['scroll-area', className]} type="auto">
      {renderViewport ? <RegisteredViewport renderViewport={renderViewport} /> : <ScrollAreaViewport class="scroll-area-viewport" asChild>
        <div class={contentClass}>{slots.default?.()}</div>
      </ScrollAreaViewport>}
      <ScrollAreaScrollbar class="scroll-area-track" orientation={orientation}>
        <ScrollAreaThumb class="scroll-area-thumb" />
      </ScrollAreaScrollbar>
    </ScrollAreaRoot>
  )
}
ScrollArea.inheritAttrs = false
