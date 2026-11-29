import { Archive, ArchiveRestore, MoreHorizontal, Trash2 } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui'
import { defineComponent, ref } from 'vue'
import type { PropType } from 'vue'
import type { Thread, ThreadAction } from '#/shared/chat.ts'
import { asError, displayError, t } from '#/web/i18n/index.ts'
import { titleFor, useInbox } from '#/web/stores/inbox.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

export const ConversationActions = defineComponent({
  props: { thread: { type: Object as PropType<Thread>, required: true } },
  setup(props) {
    const inbox = useInbox()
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

    return () => (
      <>
        <DropdownMenuRoot>
          <DropdownMenuTrigger asChild>
            <button
              class="icon-button conversation-menu-trigger"
              type="button"
              aria-label={t('conversationActions', { name: titleFor(props.thread) })}
              disabled={busy.value}
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent class="sidebar-action-menu" align="end" sideOffset={4}>
              <ScrollArea class="menu-scroll">
                <DropdownMenuItem
                  class="sidebar-action-item"
                  onSelect={() => void change(inbox.showArchived ? 'unarchive' : 'archive')}
                >
                  {inbox.showArchived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
                  {t(inbox.showArchived ? 'restoreConversation' : 'archiveConversation')}
                </DropdownMenuItem>
                <DropdownMenuItem class="sidebar-action-item danger" onSelect={() => showConfirmation(true)}>
                  <Trash2 size={15} aria-hidden="true" /> {t('deleteConversation')}
                </DropdownMenuItem>
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
        {error.value && !confirming.value && <p class="sidebar-action-error" role="alert">{displayError(error.value)}</p>}
        <DialogRoot open={confirming.value} onUpdate:open={showConfirmation}>
          <DialogPortal>
            <DialogOverlay class="settings-overlay" />
            <DialogContent class="settings">
              <header class="settings-heading">
                <DialogTitle>{t('deleteConversation')}</DialogTitle>
              </header>
              <ScrollArea class="dialog-scroll">
                <div class="workspace-form">
                  <DialogDescription>{t('deleteConversationWarning', { name: titleFor(props.thread) })}</DialogDescription>
                  {error.value && <p class="workspace-form-error" role="alert">{displayError(error.value)}</p>}
                  <div class="workspace-form-actions">
                    <DialogClose asChild>
                      <button type="button" class="quiet-button" disabled={busy.value}>{t('cancel')}</button>
                    </DialogClose>
                    <button type="button" class="small-primary delete-conversation" disabled={busy.value} onClick={() => void change('delete')}>
                      {t('deleteConversation')}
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
