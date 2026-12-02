import { LoaderCircle, Plus, X } from '@lucide/vue'
import { defineComponent, ref } from 'vue'
import type { PropType, Ref } from 'vue'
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
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { asError, displayError, t } from '#/web/i18n/index.ts'

export const AddWorkspaceDialog = defineComponent({
  props: {
    triggerRef: { type: Object as PropType<Ref<HTMLButtonElement | undefined>>, required: true },
    disabled: Boolean,
  },
  emits: { savingChange: (saving: boolean) => typeof saving === 'boolean' },
  setup(props, { emit }) {
    const inbox = useInbox()
    const pathInput = ref<HTMLInputElement>()
    const adding = ref(false)
    const saving = ref(false)
    const path = ref('')
    const error = ref<Error | null>(null)

    function updateDialog(open: boolean) {
      if (saving.value) return
      if (open) {
        path.value = ''
        error.value = null
      }
      adding.value = open
    }

    async function add(event: Event) {
      event.preventDefault()
      if (saving.value || !path.value.trim()) return
      saving.value = true
      emit('savingChange', true)
      error.value = null
      try {
        await inbox.addWorkspace(path.value)
        adding.value = false
      } catch (cause) {
        error.value = asError(cause)
      } finally {
        saving.value = false
        emit('savingChange', false)
      }
    }

    return () => (
      <DialogRoot open={adding.value} onUpdate:open={updateDialog}>
        <DialogTrigger asChild>
          <button
            ref={props.triggerRef}
            class="icon-button"
            type="button"
            aria-label={t('addWorkspace')}
            title={t('addWorkspace')}
            disabled={props.disabled}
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
    )
  },
})
