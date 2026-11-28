import { asError, displayError, t } from '../i18n/index.ts'
import { defineComponent, ref } from 'vue'
import { Folder, Plus, X } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from 'reka-ui'
import { useInbox } from '../stores/inbox.ts'

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export const WorkspaceNavigation = defineComponent({
  setup() {
    const inbox = useInbox()
    const list = ref<HTMLUListElement>()
    const pathInput = ref<HTMLInputElement>()
    const adding = ref(false)
    const path = ref('')
    const error = ref<Error | null>(null)
    const saving = ref(false)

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
        list.value?.querySelectorAll('button')[next]?.focus()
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

    return () => (
      <nav class="workspace-navigation" aria-labelledby="workspace-heading">
        <div class="navigator-heading">
          <h2 id="workspace-heading">{t('workspaces')}</h2>
          <DialogRoot open={adding.value} onUpdate:open={updateDialog}>
            <DialogTrigger asChild>
              <button class="icon-button" type="button" aria-label={t('addWorkspace')} title={t('addWorkspace')}>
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
              </DialogContent>
            </DialogPortal>
          </DialogRoot>
        </div>
        <ul class="workspace-list" ref={list}>
          {inbox.workspaces.map((workspace, index) => (
            <li key={workspace.id}>
              <button
                class={['workspace-row', inbox.activeWorkspaceId === workspace.id && 'is-selected']}
                type="button"
                aria-current={inbox.activeWorkspaceId === workspace.id ? 'true' : undefined}
                aria-description={workspace.path}
                title={workspace.path}
                onClick={() => inbox.switchWorkspace(workspace.id)}
                onKeydown={(event) => navigateWorkspace(event, index)}
              >
                <Folder size={15} aria-hidden="true" />
                <span>{folderName(workspace.path)}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
    )
  },
})
