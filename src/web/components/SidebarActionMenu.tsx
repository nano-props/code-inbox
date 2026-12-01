import { MoreHorizontal } from '@lucide/vue'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui'
import type { FunctionalComponent, Ref, VNodeChild } from 'vue'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

interface SidebarActionMenuProps {
  label: string
  disabled?: boolean
  triggerRef?: Ref<HTMLButtonElement | null>
  onCloseAutoFocus?: (event: Event) => void
}

export const SidebarActionMenu: FunctionalComponent<SidebarActionMenuProps> = (props, { slots }) => (
  <div class="sidebar-action-slot [grid-area:1_/_2] relative flex items-center py-1 pe-[var(--sidebar-action-inset)] pointer-events-none">
    <DropdownMenuRoot modal={false}>
      <DropdownMenuTrigger asChild disabled={props.disabled}>
        <button ref={props.triggerRef} class="sidebar-action-trigger grid place-items-center w-[var(--sidebar-action-width)] h-6 rounded-md bg-transparent pointer-events-auto [transition:background-color_100ms_ease-out,_color_100ms_ease-out,_opacity_100ms_ease-out]" type="button" title={props.label} aria-label={props.label}>
          <MoreHorizontal size={16} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          class="sidebar-action-menu z-12 w-max min-w-[min(12rem,_var(--reka-dropdown-menu-content-available-width))] max-w-[min(18rem,_var(--reka-dropdown-menu-content-available-width))] overflow-hidden border border-edge rounded-md text-ink bg-overlay shadow-inbox-md outline-none"
          align="end"
          sideOffset={4}
          onCloseAutoFocus={props.onCloseAutoFocus}
        >
          <ScrollArea class="max-h-[max(0px,_calc(var(--reka-dropdown-menu-content-available-height,_100dvh)_-_2px))]" contentClass="grid gap-0.5 p-1">
            {slots.default?.()}
          </ScrollArea>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenuRoot>
  </div>
)
SidebarActionMenu.props = ['label', 'disabled', 'triggerRef', 'onCloseAutoFocus']

interface SidebarActionItemProps {
  icon: VNodeChild
  label: string
  disabled?: boolean
  destructive?: boolean
  onSelect: () => void
}

export const SidebarActionItem: FunctionalComponent<SidebarActionItemProps> = (props) => (
  <DropdownMenuItem
    class={['sidebar-action-item flex items-center gap-2 min-w-0 h-8 px-2 rounded-sm text-ui outline-none [transition:background-color_100ms_ease-out]', props.destructive && 'danger']}
    disabled={props.disabled}
    onSelect={props.onSelect}
  >
    <span class="sidebar-action-icon flex flex-none text-muted" aria-hidden="true">{props.icon}</span>
    <span class="truncate">{props.label}</span>
  </DropdownMenuItem>
)
SidebarActionItem.props = ['icon', 'label', 'disabled', 'destructive', 'onSelect']
