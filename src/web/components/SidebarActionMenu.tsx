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
  <div class="sidebar-action-slot">
    <DropdownMenuRoot modal={false}>
      <DropdownMenuTrigger asChild disabled={props.disabled}>
        <button ref={props.triggerRef} class="sidebar-action-trigger" type="button" title={props.label} aria-label={props.label}>
          <MoreHorizontal size={16} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          class="sidebar-action-menu"
          align="end"
          sideOffset={4}
          onCloseAutoFocus={props.onCloseAutoFocus}
        >
          <ScrollArea class="sidebar-action-scroll" contentClass="sidebar-action-items">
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
    class={['sidebar-action-item', props.destructive && 'danger']}
    disabled={props.disabled}
    onSelect={props.onSelect}
  >
    <span class="sidebar-action-icon" aria-hidden="true">{props.icon}</span>
    <span class="sidebar-action-label">{props.label}</span>
  </DropdownMenuItem>
)
SidebarActionItem.props = ['icon', 'label', 'disabled', 'destructive', 'onSelect']
