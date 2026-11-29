import { asError, displayError, t } from '#/web/i18n/index.ts'
import { defineComponent, nextTick, ref } from 'vue'
import { ArrowDownToLine, ArrowUpToLine, Folder, Info, MoreHorizontal, Plus, X } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui'
import type { WorkspaceOrderEdge } from '#/shared/chat.ts'
import { useInbox } from '#/web/stores/inbox.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export const WorkspaceNavigation = defineComponent({
  setup() {
    const inbox = useInbox()
    const list = ref<HTMLUListElement>()
    const addButton = ref<HTMLButtonElement>()
    const pathInput = ref<HTMLInputElement>()
    const adding = ref(false)
    const path = ref('')
    const error = ref<Error | null>(null)
    const saving = ref(false)
    const changing = ref(false)
    const rowError = ref<Error | null>(null)
    const detailsId = ref<string>()

    function updateDialog(open: boolean) {
      if (saving.value) return
      if (open) {
        path.value = ''
        error.value = null
      }
      adding.value = open
    }

    function navigateWorkspace(event: KeyboardEvent, index: number) {
      const count = inbox.workspaces.length
      let next: number
      switch (event.key) {
        case 'ArrowUp':
          next = (index + count - 1) % count
          break
        case 'ArrowDown':
          next = (index + 1) % count
          break
        case 'Home':
          next = 0
          break
        case 'End':
          next = count - 1
          break
        default:
          return
      }
      event.preventDefault()
      const workspace = inbox.workspaces[next]
      if (workspace) {
        inbox.switchWorkspace(workspace.id)
        list.value?.querySelectorAll<HTMLButtonElement>('.workspace-row')[next]?.focus()
      }
    }

    async function add(event: Event) {
      event.preventDefault()
      if (saving.value || !path.value.trim()) return
      saving.value = true
      error.value = null
      try {
        await inbox.addWorkspace(path.value)
        adding.value = false
      } catch (cause) {
        error.value = asError(cause)
      } finally {
        saving.value = false
      }
    }

    async function changeWorkspace(action: () => Promise<void>) {
      if (changing.value || saving.value) return false
      changing.value = true
      rowError.value = null
      try {
        await action()
        return true
      } catch (cause) {
        rowError.value = asError(cause)
        return false
      } finally {
        changing.value = false
      }
    }

    async function close(id: string, index: number) {
      if (!await changeWorkspace(() => inbox.closeWorkspace(id))) return
      await nextTick()
      const rows = list.value?.querySelectorAll<HTMLButtonElement>('.workspace-row')
      const next = rows?.[index] ?? rows?.[index - 1] ?? addButton.value
      next?.focus()
    }

    async function move(id: string, edge: WorkspaceOrderEdge) {
      if (!await changeWorkspace(() => inbox.moveWorkspace(id, edge))) return
      await nextTick()
      workspaceMenu(id)?.focus()
    }

    function workspaceMenu(id: string) {
      const index = inbox.workspaces.findIndex((workspace) => workspace.id === id)
      return list.value?.querySelectorAll<HTMLButtonElement>('.workspace-menu-trigger')[index]
    }

    return () => (
      <nav class="workspace-navigation" aria-labelledby="workspace-heading">
        <div class="navigator-heading">
          <h2 id="workspace-heading">{t('workspaces')}</h2>
          <DialogRoot open={adding.value} onUpdate:open={updateDialog}>
            <DialogTrigger asChild>
              <button
                ref={addButton}
                class="icon-button"
                type="button"
                aria-label={t('addWorkspace')}
                title={t('addWorkspace')}
                disabled={changing.value}
              >
                <Plus size={16} />
              </button>
            </DialogTrigger>
            <DialogPortal>
              <DialogOverlay class="settings-overlay" />
              <DialogContent
                class="settings"
                onOpenAutoFocus={(event) => {
                  event.preventDefault()
                  pathInput.value?.focus()
                }}
              >
                <header class="settings-heading">
                  <DialogTitle>{t('addWorkspace')}</DialogTitle>
                  <DialogClose asChild>
                    <button
                      class="icon-button"
                      type="button"
                      aria-label={t('closeAddWorkspace')}
                      disabled={saving.value}
                    >
                      <X size={17} />
                    </button>
                  </DialogClose>
                </header>
                <ScrollArea class="dialog-scroll">
                  <form class="workspace-form" onSubmit={add}>
                    <DialogDescription>{t('workspaceDescription')}</DialogDescription>
                    <label for="workspace-path">{t('workspaceDirectory')}</label>
                    <input
                      id="workspace-path"
                      ref={pathInput}
                      value={path.value}
                      placeholder="/path/to/project"
                      onInput={(event) => (path.value = (event.target as HTMLInputElement).value)}
                    />
                    {error.value && (
                      <p class="workspace-form-error" role="alert">
                        {displayError(error.value)}
                      </p>
                    )}
                    <div class="workspace-form-actions">
                      <DialogClose asChild>
                        <button type="button" class="quiet-button" disabled={saving.value}>
                          {t('cancel')}
                        </button>
                      </DialogClose>
                      <button type="submit" class="small-primary" disabled={saving.value || !path.value.trim()}>
                        {saving.value ? t('addingWorkspace') : t('addWorkspace')}
                      </button>
                    </div>
                  </form>
                </ScrollArea>
              </DialogContent>
            </DialogPortal>
          </DialogRoot>
        </div>
        <ul class="workspace-list" ref={list}>
          {inbox.workspaces.map((workspace, index) => (
            <li class="workspace-entry" key={workspace.id}>
              <button
                class={['workspace-row', inbox.activeWorkspaceId === workspace.id && 'is-selected']}
                type="button"
                aria-current={inbox.activeWorkspaceId === workspace.id ? 'true' : undefined}
                aria-description={workspace.displayPath ?? workspace.path}
                title={workspace.displayPath ?? workspace.path}
                onClick={() => inbox.switchWorkspace(workspace.id)}
                onKeydown={(event) => navigateWorkspace(event, index)}
              >
                <Folder size={15} aria-hidden="true" />
                <span>{folderName(workspace.path)}</span>
              </button>
              <DropdownMenuRoot>
                <DropdownMenuTrigger asChild>
                  <button
                    class="icon-button workspace-menu-trigger"
                    type="button"
                    aria-label={t('workspaceActions', { name: folderName(workspace.path) })}
                    disabled={saving.value}
                  >
                    <MoreHorizontal size={16} aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuContent
                    class="sidebar-action-menu"
                    align="end"
                    sideOffset={4}
                    onCloseAutoFocus={(event) => {
                      if (detailsId.value === workspace.id) event.preventDefault()
                    }}
                  >
                    <ScrollArea class="menu-scroll">
                      <DropdownMenuItem class="sidebar-action-item" onSelect={() => (detailsId.value = workspace.id)}>
                        <Info size={15} aria-hidden="true" /> {t('details')}
                      </DropdownMenuItem>
                      <DropdownMenuItem class="sidebar-action-item" disabled={changing.value || index === 0}
                        onSelect={() => void move(workspace.id, 'first')}>
                        <ArrowUpToLine size={15} aria-hidden="true" /> {t('moveWorkspaceFirst')}
                      </DropdownMenuItem>
                      <DropdownMenuItem class="sidebar-action-item"
                        disabled={changing.value || index === inbox.workspaces.length - 1}
                        onSelect={() => void move(workspace.id, 'last')}>
                        <ArrowDownToLine size={15} aria-hidden="true" /> {t('moveWorkspaceLast')}
                      </DropdownMenuItem>
                      <DropdownMenuItem class="sidebar-action-item danger" disabled={changing.value}
                        onSelect={() => void close(workspace.id, index)}>
                        <X size={15} aria-hidden="true" /> {t('closeWorkspace')}
                      </DropdownMenuItem>
                    </ScrollArea>
                  </DropdownMenuContent>
                </DropdownMenuPortal>
              </DropdownMenuRoot>
              <DialogRoot
                open={detailsId.value === workspace.id}
                onUpdate:open={(open) => { if (!open) detailsId.value = undefined }}
              >
                <DialogPortal>
                  <DialogOverlay class="settings-overlay" />
                  <DialogContent
                    class="settings"
                    onCloseAutoFocus={(event) => {
                      event.preventDefault()
                      workspaceMenu(workspace.id)?.focus()
                    }}
                  >
                    <header class="settings-heading">
                      <DialogTitle>{t('workspaceDetails')}</DialogTitle>
                      <DialogClose asChild>
                        <button class="icon-button" type="button" aria-label={t('closeWorkspaceDetails')}>
                          <X size={17} aria-hidden="true" />
                        </button>
                      </DialogClose>
                    </header>
                    <ScrollArea class="dialog-scroll">
                      <DialogDescription as="dl" class="workspace-details">
                        <div>
                          <dt>{t('workspaceName')}</dt>
                          <dd>{folderName(workspace.path)}</dd>
                        </div>
                        <div>
                          <dt>{t('workspaceDirectory')}</dt>
                          <dd><code title={workspace.path}>{workspace.displayPath ?? workspace.path}</code></dd>
                        </div>
                      </DialogDescription>
                    </ScrollArea>
                  </DialogContent>
                </DialogPortal>
              </DialogRoot>
            </li>
          ))}
        </ul>
        {rowError.value && <p class="sidebar-action-error" role="alert">{displayError(rowError.value)}</p>}
      </nav>
    )
  },
})
