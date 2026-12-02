import { ArrowDownToLine, ArrowUpToLine, Folder, FolderTree, Info, X } from '@lucide/vue'
import { TooltipContent, TooltipPortal, TooltipRoot, TooltipTrigger } from 'reka-ui'
import { defineComponent, ref } from 'vue'
import type { PropType } from 'vue'
import { backendNames } from '#/shared/backends.ts'
import type { Workspace, WorkspaceOrderEdge } from '#/shared/workspaces.ts'
import { agentIcons } from '#/web/assets/agent-icons/index.ts'
import { SidebarActionItem, SidebarActionMenu } from '#/web/components/SidebarActionMenu.tsx'
import { t } from '#/web/i18n/index.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { WorkspaceDetailsDialog } from '#/web/inbox/workspaces/WorkspaceDetailsDialog.tsx'

export const WorkspaceRow = defineComponent({
  props: {
    workspace: { type: Object as PropType<Workspace>, required: true },
    name: { type: String, required: true },
    menuDisabled: Boolean,
    canClose: Boolean,
    canMoveFirst: Boolean,
    canMoveLast: Boolean,
    onNavigate: { type: Function as PropType<(event: KeyboardEvent) => void>, required: true },
    onMenuCloseAutoFocus: { type: Function as PropType<(event: Event) => void>, required: true },
    onOpenFiles: { type: Function as PropType<() => void>, required: true },
    onMove: { type: Function as PropType<(edge: WorkspaceOrderEdge) => void>, required: true },
    onCloseWorkspace: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    const inbox = useInbox()
    const detailsOpen = ref(false)
    const menuTrigger = ref<HTMLButtonElement | null>(null)

    return () => {
      const { workspace, name } = props
      const agent = inbox.workspaceAgent(workspace.id)
      const agentName = agent && backendNames[agent]
      const displayPath = workspace.displayPath ?? workspace.path
      const selected = inbox.activeWorkspaceId === workspace.id

      return (
        <li class="sidebar-row">
          <TooltipRoot>
            <TooltipTrigger asChild>
              <button
                class={['workspace-row flex w-full min-w-0 min-h-8 items-center gap-[0.55rem] compact:min-h-[2.55rem] py-1 px-[0.55rem] rounded-md text-left text-ui', selected && 'is-selected']}
                type="button"
                aria-current={selected ? 'true' : undefined}
                aria-description={[displayPath, agentName && `${t('workspaceAgent')} ${agentName}`].filter(Boolean).join(' · ')}
                onClick={() => inbox.switchWorkspace(workspace.id)}
                onKeydown={props.onNavigate}
              >
                {agent ? (
                  <span
                    aria-hidden="true"
                    class="workspace-agent-icon size-4 bg-current mask-contain mask-center mask-no-repeat"
                    style={{ maskImage: `url("${agentIcons[agent]}")` }}
                  />
                ) : <Folder size={16} aria-hidden="true" />}
                <span class="min-w-0 truncate uppercase">{name}</span>
              </button>
            </TooltipTrigger>
            <TooltipPortal>
              <TooltipContent
                side="bottom"
                align="start"
                sideOffset={4}
                class="workspace-tooltip"
              >
                {agentName && <div class="font-semibold">{agentName}</div>}
                <div>{displayPath}</div>
              </TooltipContent>
            </TooltipPortal>
          </TooltipRoot>
          <SidebarActionMenu
            label={t('workspaceActions', { name })}
            disabled={props.menuDisabled}
            triggerRef={menuTrigger}
            onCloseAutoFocus={(event) => {
              if (detailsOpen.value) event.preventDefault()
              else props.onMenuCloseAutoFocus(event)
            }}
          >
            <SidebarActionItem
              icon={<FolderTree />}
              label={t('workspaceFiles')}
              onSelect={props.onOpenFiles}
            />
            <SidebarActionItem
              icon={<Info />}
              label={t('details')}
              onSelect={() => (detailsOpen.value = true)}
            />
            <SidebarActionItem
              icon={<ArrowUpToLine />}
              label={t('moveWorkspaceFirst')}
              disabled={!props.canMoveFirst}
              onSelect={() => props.onMove('first')}
            />
            <SidebarActionItem
              icon={<ArrowDownToLine />}
              label={t('moveWorkspaceLast')}
              disabled={!props.canMoveLast}
              onSelect={() => props.onMove('last')}
            />
            <SidebarActionItem
              icon={<X />}
              label={t('closeWorkspace')}
              disabled={!props.canClose}
              destructive
              onSelect={props.onCloseWorkspace}
            />
          </SidebarActionMenu>
          <WorkspaceDetailsDialog
            workspace={workspace}
            name={name}
            open={detailsOpen.value}
            onClose={() => (detailsOpen.value = false)}
            onClosed={() => menuTrigger.value?.focus()}
          />
        </li>
      )
    }
  },
})
