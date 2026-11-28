import { ScrollAreaRoot, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaViewport } from 'reka-ui'
import type { FunctionalComponent, HTMLAttributes, Ref } from 'vue'

interface ScrollAreaProps {
  class?: string
  contentClass?: string
  orientation?: 'vertical' | 'horizontal'
  viewportRef?: Ref<HTMLDivElement | null>
  viewportOnScroll?: (event: Event) => void
}

export const ScrollArea: FunctionalComponent<ScrollAreaProps> = (
  { class: className, contentClass, orientation = 'vertical', viewportRef, viewportOnScroll },
  { slots },
) => {
  const viewportAttributes: HTMLAttributes = { class: 'scroll-area-viewport', onScroll: viewportOnScroll }

  return (
    <ScrollAreaRoot class={['scroll-area', className]} type="auto">
      <ScrollAreaViewport
        {...viewportAttributes}
        asChild
        ref={viewportRef && ((component) => {
          const exposed = component as { viewportElement?: HTMLDivElement } | null
          viewportRef.value = exposed?.viewportElement ?? null
        })}
      >
        <div class={contentClass}>{slots.default?.()}</div>
      </ScrollAreaViewport>
      <ScrollAreaScrollbar class="scroll-area-track" orientation={orientation}>
        <ScrollAreaThumb class="scroll-area-thumb" />
      </ScrollAreaScrollbar>
    </ScrollAreaRoot>
  )
}
ScrollArea.inheritAttrs = false
