import { Archive, ArchiveRestore, LoaderCircle, Trash2 } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import { defineComponent, nextTick, ref } from 'vue'
import type { PropType } from 'vue'
import type { Thread, ThreadAction } from '#/shared/threads.ts'
import { asError, displayError, t } from '#/web/i18n/index.ts'
import { threadTitleFor, useInbox } from '#/web/inbox/inbox-store.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { SidebarActionItem, SidebarActionMenu } from '#/web/components/SidebarActionMenu.tsx'

export const ThreadActions = defineComponent({
  props: { thread: { type: Object as PropType<Thread>, required: true } },
  setup(props) {
    const inbox = useInbox()
    const trigger = ref<HTMLButtonElement | null>(null)
    const confirming = ref(false)
    const busy = ref(false)
    const error = ref<Error | null>(null)

    async function change(action: ThreadAction) {
      if (busy.value) return
      busy.value = true
      error.value = null
      try {
        await inbox.changeThread(props.thread.id, action)
        confirming.value = false
      } catch (cause) {
        error.value = asError(cause)
      } finally {
        busy.value = false
      }
    }

    function showConfirmation(open: boolean) {
      if (busy.value) return
      error.value = null
      confirming.value = open
    }

    function restoreMenuFocus(event: Event) {
      event.preventDefault()
      void nextTick(() => {
        if (document.activeElement === document.body) trigger.value?.focus()
      })
    }

    return () => (
      <>
        <SidebarActionMenu label={t('threadActions', { name: threadTitleFor(props.thread) })} triggerRef={trigger}>
          {inbox.canArchive && <SidebarActionItem
            icon={inbox.showArchived ? <ArchiveRestore /> : <Archive />}
            label={t(inbox.showArchived ? 'restoreThread' : 'archiveThread')}
            disabled={busy.value}
            onSelect={() => void change(inbox.showArchived ? 'unarchive' : 'archive')}
          />}
          {inbox.canDelete && <SidebarActionItem
            icon={<Trash2 />}
            label={t('deleteThread')}
            disabled={busy.value}
            destructive
            onSelect={() => showConfirmation(true)}
          />}
        </SidebarActionMenu>
        {error.value && !confirming.value && <p class="sidebar-action-error" role="alert">{displayError(error.value)}</p>}
        <DialogRoot open={confirming.value} onUpdate:open={showConfirmation}>
          <DialogPortal>
            <DialogOverlay class="settings-overlay" />
            <DialogContent class="settings" data-thread-id={props.thread.id} onCloseAutoFocus={restoreMenuFocus}>
              <header class="settings-heading">
                <DialogTitle>{t('deleteThread')}</DialogTitle>
              </header>
              <ScrollArea>
                <div class="workspace-form">
                  <DialogDescription class="text-muted">{t('deleteThreadWarning', { name: threadTitleFor(props.thread) })}</DialogDescription>
                  {error.value && <p class="text-danger-text" role="alert">{displayError(error.value)}</p>}
                  <div class="workspace-form-actions">
                    <DialogClose asChild>
                      <button type="button" class="quiet-button" disabled={busy.value}>{t('cancel')}</button>
                    </DialogClose>
                    <button
                      type="button"
                      class="small-primary destructive-button"
                      aria-disabled={busy.value || undefined}
                      aria-busy={busy.value || undefined}
                      onClick={() => void change('delete')}
                    >
                      {busy.value && <LoaderCircle class="me-1.5 flex-none motion-safe:animate-spin" size={14} aria-hidden="true" />}
                      {t('deleteThread')}
                    </button>
                  </div>
                </div>
              </ScrollArea>
            </DialogContent>
          </DialogPortal>
        </DialogRoot>
      </>
    )
  },
})
