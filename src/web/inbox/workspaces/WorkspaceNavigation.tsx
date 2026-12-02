import { asError, displayError, t } from '#/web/i18n/index.ts'
import { computed, defineComponent, nextTick, ref, shallowRef, watch } from 'vue'
import { TooltipProvider } from 'reka-ui'
import type { WorkspaceOrderEdge } from '#/shared/workspaces.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { readStorage, storageKeys, writeStorage } from '#/web/browser-storage.ts'
import { AddWorkspaceDialog } from '#/web/inbox/workspaces/AddWorkspaceDialog.tsx'
import { WorkspaceFilesDialog } from '#/web/inbox/workspaces/WorkspaceFilesDialog.tsx'
import { WorkspaceRow } from '#/web/inbox/workspaces/WorkspaceRow.tsx'
import { WorkspaceFilterButton } from '#/web/inbox/workspaces/WorkspaceFilterButton.tsx'
import { usePreferences } from '#/web/settings/preferences-store.ts'

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export const WorkspaceNavigation = defineComponent({
  setup() {
    const inbox = useInbox()
    const preferences = usePreferences()
    const visibleWorkspaces = computed(() => {
      const current = inbox.activeWorkspace
      return preferences.showActiveWorkspaceOnly && current ? [current] : inbox.workspaces
    })
    const list = ref<HTMLUListElement>()
    const addButton = ref<HTMLButtonElement>()
    const addingWorkspace = ref(false)
    const changing = ref(false)
    const rowError = ref<Error | null>(null)
    const savedFilesWorkspace = readStorage(storageKeys.fileDialogWorkspace)
    const files = shallowRef(savedFilesWorkspace ? { id: savedFilesWorkspace, open: true } : undefined)

    const filesWorkspace = computed(() => inbox.workspaces.find(({ id }) => id === files.value?.id))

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

    function navigateWorkspace(event: KeyboardEvent, index: number) {
      const count = visibleWorkspaces.value.length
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
      if (next === index) return
      const workspace = visibleWorkspaces.value[next]
      if (workspace) {
        inbox.switchWorkspace(workspace.id)
        list.value?.querySelectorAll<HTMLButtonElement>('.workspace-row')[next]?.focus()
      }
    }

    async function changeWorkspace(action: () => Promise<void>) {
      if (changing.value || addingWorkspace.value) return false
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
      const index = visibleWorkspaces.value.findIndex((workspace) => workspace.id === id)
      return list.value?.querySelectorAll<HTMLButtonElement>('.sidebar-action-trigger')[index]
    }

    return () => {
      const fileWorkspace = filesWorkspace.value
      return (
        <nav class="my-0 mx-[0.45rem] pt-[0.35rem] px-0 pb-2 border-b border-b-line" aria-labelledby="workspace-heading">
          <div class="navigator-heading gap-[0.1rem]">
            <h2 id="workspace-heading">{t('workspaces')}</h2>
            <WorkspaceFilterButton
              class="ms-auto"
              currentOnly={preferences.showActiveWorkspaceOnly}
              hasCurrentWorkspace={Boolean(inbox.activeWorkspace)}
              onToggle={() => (preferences.showActiveWorkspaceOnly = !preferences.showActiveWorkspaceOnly)}
            />
            <AddWorkspaceDialog
              triggerRef={addButton}
              disabled={changing.value}
              onSavingChange={(value) => (addingWorkspace.value = value)}
            />
          </div>
          <TooltipProvider delayDuration={350} disableHoverableContent>
            <ul class="grid gap-[0.15rem]" ref={list}>
              {visibleWorkspaces.value.map((workspace, index) => (
                <WorkspaceRow
                  key={workspace.id}
                  workspace={workspace}
                  name={folderName(workspace.path)}
                  menuDisabled={addingWorkspace.value}
                  canClose={!changing.value}
                  canMoveFirst={!changing.value && workspace.id !== inbox.workspaces[0]?.id}
                  canMoveLast={!changing.value && workspace.id !== inbox.workspaces.at(-1)?.id}
                  onNavigate={(event) => navigateWorkspace(event, index)}
                  onMenuCloseAutoFocus={(event) => {
                    if (files.value?.id === workspace.id) event.preventDefault()
                  }}
                  onOpenFiles={() => openFiles(workspace.id)}
                  onMove={(edge) => void move(workspace.id, edge)}
                  onCloseWorkspace={() => void close(workspace.id, index)}
                />
              ))}
            </ul>
          </TooltipProvider>
          {fileWorkspace && files.value && (
            <WorkspaceFilesDialog
              key={fileWorkspace.id}
              workspace={fileWorkspace}
              name={folderName(fileWorkspace.path)}
              open={files.value.open}
              onClose={() => closeFiles(fileWorkspace.id)}
              onClosed={() => {
                const current = files.value
                if (current?.id !== fileWorkspace.id || current.open) return
                files.value = undefined
                const target = workspaceMenu(current.id) ?? addButton.value
                target?.focus()
              }}
            />
          )}
          {rowError.value && <p class="sidebar-action-error" role="alert">{displayError(rowError.value)}</p>}
        </nav>
      )
    }
  },
})
