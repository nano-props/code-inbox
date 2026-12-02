import { asError, displayError, t } from '#/web/i18n/index.ts'
import { defineComponent, nextTick, ref, shallowRef, watch } from 'vue'
import { ArrowDownToLine, ArrowUpToLine, Folder, FolderTree, Info, LoaderCircle, Plus, X } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipRoot,
  TooltipTrigger,
} from 'reka-ui'
import type { WorkspaceOrderEdge } from '#/shared/workspaces.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { readStorage, storageKeys, writeStorage } from '#/web/browser-storage.ts'
import { backendIds, backendNames, isBackendId } from '#/shared/backends.ts'
import { agentIcons } from '#/web/assets/agent-icons/index.ts'
import { SelectField } from '#/web/components/SelectField.tsx'
import { WorkspaceFilesDialog } from '#/web/inbox/workspaces/WorkspaceFilesDialog.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { SidebarActionItem, SidebarActionMenu } from '#/web/components/SidebarActionMenu.tsx'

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
    const savedFilesWorkspace = readStorage(storageKeys.fileDialogWorkspace)
    const files = shallowRef(savedFilesWorkspace ? { id: savedFilesWorkspace, open: true } : undefined)

    function openFiles(id: string) {
      files.value = { id, open: true }
      writeStorage(storageKeys.fileDialogWorkspace, id)
    }

    function forgetFilesWorkspace(id: string) {
      if (readStorage(storageKeys.fileDialogWorkspace) === id) writeStorage(storageKeys.fileDialogWorkspace, null)
    }

    function closeFiles(id: string) {
      if (files.value?.id !== id || !files.value.open) return
      files.value = { id, open: false }
      forgetFilesWorkspace(id)
    }

    watch([() => inbox.catalogPhase, () => inbox.workspaces], ([phase, workspaces]) => {
      const current = files.value
      if (phase !== 'ready' || !current || workspaces.some((workspace) => workspace.id === current.id)) return
      files.value = undefined
      forgetFilesWorkspace(current.id)
    }, { immediate: true })

    watch(detailsId, (id, _, onCleanup) => {
      if (!id) return
      const read = new AbortController()
      onCleanup(() => read.abort())
      void inbox.refreshBackendAvailability(read.signal)
    })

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
      if (document.activeElement !== document.body) return
      const rows = list.value?.querySelectorAll<HTMLButtonElement>('.workspace-row')
      const next = rows?.[index] ?? rows?.[index - 1] ?? addButton.value
      next?.focus()
    }

    async function move(id: string, edge: WorkspaceOrderEdge) {
      if (!await changeWorkspace(() => inbox.moveWorkspace(id, edge))) return
      await nextTick()
      if (document.activeElement === document.body) workspaceMenu(id)?.focus()
    }

    function workspaceMenu(id: string) {
      const index = inbox.workspaces.findIndex((workspace) => workspace.id === id)
      return list.value?.querySelectorAll<HTMLButtonElement>('.sidebar-action-trigger')[index]
    }

    return () => (
      <nav class="my-0 mx-[0.45rem] pt-[0.35rem] px-0 pb-2 border-b border-b-line" aria-labelledby="workspace-heading">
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
                <ScrollArea>
                  <form class="workspace-form" onSubmit={add}>
                    <DialogDescription class="text-muted">{t('workspaceDescription')}</DialogDescription>
                    <label for="workspace-path" class="font-semibold">{t('workspaceDirectory')}</label>
                    <input
                      id="workspace-path"
                      class="min-w-0 rounded-md border border-input-edge bg-control px-[0.55rem] py-[0.42rem] compact:text-inbox-base"
                      ref={pathInput}
                      value={path.value}
                      placeholder="/path/to/project"
                      onInput={(event) => (path.value = (event.target as HTMLInputElement).value)}
                    />
                    {error.value && (
                      <p class="text-danger-text" role="alert">
                        {displayError(error.value)}
                      </p>
                    )}
                    <div class="workspace-form-actions">
                      <DialogClose asChild>
                        <button type="button" class="quiet-button" disabled={saving.value}>
                          {t('cancel')}
                        </button>
                      </DialogClose>
                      <button type="submit" class="small-primary" disabled={saving.value || !path.value.trim()} aria-busy={saving.value || undefined}>
                        {saving.value && <LoaderCircle class="me-1.5 flex-none motion-safe:animate-spin" size={14} aria-hidden="true" />}
                        {t('addWorkspace')}
                      </button>
                    </div>
                  </form>
                </ScrollArea>
              </DialogContent>
            </DialogPortal>
          </DialogRoot>
        </div>
        <TooltipProvider delayDuration={350} disableHoverableContent>
          <ul class="grid gap-[0.15rem]" ref={list}>
            {inbox.workspaces.map((workspace, index) => {
              const agent = inbox.workspaceAgent(workspace.id)
              const agentName = agent && backendNames[agent]
              const preferredAgent = inbox.workspaceAgentPreference(workspace.id)
              const displayPath = workspace.displayPath ?? workspace.path
              return <li class="sidebar-row" key={workspace.id}>
                <TooltipRoot>
                  <TooltipTrigger asChild>
                    <button
                      class={['workspace-row flex w-full min-w-0 min-h-8 items-center gap-[0.55rem] compact:min-h-[2.55rem] py-1 px-[0.55rem] rounded-md text-left text-ui', inbox.activeWorkspaceId === workspace.id && 'is-selected']}
                      type="button"
                      aria-current={inbox.activeWorkspaceId === workspace.id ? 'true' : undefined}
                      aria-description={[displayPath, agentName && `${t('workspaceAgent')} ${agentName}`].filter(Boolean).join(' · ')}
                      onClick={() => inbox.switchWorkspace(workspace.id)}
                      onKeydown={(event) => navigateWorkspace(event, index)}
                    >
                      {agent ? (
                        <span
                          aria-hidden="true"
                          class="workspace-agent-icon size-4 bg-current mask-contain mask-center mask-no-repeat"
                          style={{ maskImage: `url("${agentIcons[agent]}")` }}
                        />
                      ) : <Folder size={16} aria-hidden="true" />}
                      <span class="min-w-0 truncate uppercase">{folderName(workspace.path)}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipPortal>
                    <TooltipContent
                      side="bottom"
                      align="start"
                      sideOffset={4}
                      class="pointer-events-none z-12 max-w-[min(22rem,var(--reka-tooltip-content-available-width))] wrap-anywhere rounded-md border border-edge bg-overlay px-2 py-1 text-inbox-xs text-ink shadow-inbox-md"
                    >
                      {agentName && <div class="font-semibold">{agentName}</div>}
                      <div>{displayPath}</div>
                    </TooltipContent>
                  </TooltipPortal>
                </TooltipRoot>
                <SidebarActionMenu
                  label={t('workspaceActions', { name: folderName(workspace.path) })}
                  disabled={saving.value}
                  onCloseAutoFocus={(event) => {
                    if (detailsId.value === workspace.id || files.value?.id === workspace.id) event.preventDefault()
                  }}
                >
                  <SidebarActionItem
                    icon={<FolderTree />}
                    label={t('workspaceFiles')}
                    onSelect={() => openFiles(workspace.id)}
                  />
                  <SidebarActionItem
                    icon={<Info />}
                    label={t('details')}
                    onSelect={() => (detailsId.value = workspace.id)}
                  />
                  <SidebarActionItem
                    icon={<ArrowUpToLine />}
                    label={t('moveWorkspaceFirst')}
                    disabled={changing.value || index === 0}
                    onSelect={() => void move(workspace.id, 'first')}
                  />
                  <SidebarActionItem
                    icon={<ArrowDownToLine />}
                    label={t('moveWorkspaceLast')}
                    disabled={changing.value || index === inbox.workspaces.length - 1}
                    onSelect={() => void move(workspace.id, 'last')}
                  />
                  <SidebarActionItem
                    icon={<X />}
                    label={t('closeWorkspace')}
                    disabled={changing.value}
                    destructive
                    onSelect={() => void close(workspace.id, index)}
                  />
                </SidebarActionMenu>
                {files.value?.id === workspace.id && (
                  <WorkspaceFilesDialog
                    workspace={workspace}
                    name={folderName(workspace.path)}
                    open={files.value.open}
                    onClose={() => closeFiles(workspace.id)}
                    onClosed={() => {
                      if (files.value?.id !== workspace.id || files.value.open) return
                      files.value = undefined
                      workspaceMenu(workspace.id)?.focus()
                    }}
                  />
                )}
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
                      <ScrollArea>
                        <DialogDescription as="dl" class="grid gap-3 p-[0.85rem] text-ui">
                          <div>
                            <dt class="mb-1 text-muted">{t('workspaceName')}</dt>
                            <dd class="wrap-anywhere">{folderName(workspace.path)}</dd>
                          </div>
                          <div>
                            <dt class="mb-1 text-muted">{t('workspaceDirectory')}</dt>
                            <dd class="wrap-anywhere"><code class="block rounded-md border border-line bg-muted-surface px-[0.55rem] py-[0.42rem] whitespace-pre-wrap" title={workspace.path}>{workspace.displayPath ?? workspace.path}</code></dd>
                          </div>
                        </DialogDescription>
                        <div class="border-t border-line px-[0.85rem] py-1">
                          <SelectField
                            id={`workspace-agent-${workspace.id}`}
                            label={t('workspaceAgent')}
                            value={preferredAgent ?? ''}
                            placeholder={t('selectAgent')}
                            options={backendIds.map((id) => {
                              const installed = inbox.backendAvailability?.[id] === true
                              return { id, label: backendNames[id], disabled: !installed, status: installed ? undefined : t('agentNotInstalled') }
                            })}
                            onChange={(value) => { if (isBackendId(value)) void inbox.setWorkspaceAgent(workspace.id, value) }}
                          />
                          {agentName && preferredAgent !== agent && (
                            <p class="pb-2 text-inbox-xs text-muted">{t('workspaceAgentFallback', { agent: agentName })}</p>
                          )}
                        </div>
                      </ScrollArea>
                    </DialogContent>
                  </DialogPortal>
                </DialogRoot>
              </li>
            })}
          </ul>
        </TooltipProvider>
        {rowError.value && <p class="sidebar-action-error" role="alert">{displayError(rowError.value)}</p>}
      </nav>
    )
  },
})
