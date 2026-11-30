import { displayError, t } from '#/web/i18n/index.ts'
import { computed, defineComponent, nextTick, onUpdated, ref, shallowRef, watch } from 'vue'
import { ArrowUp, CircleAlert, Paperclip, Square, X } from '@lucide/vue'
import { attachmentName } from '#/shared/attachments.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { ApprovalCard } from '#/web/inbox/chat/ApprovalCard.tsx'
import { ApprovalModePicker } from '#/web/inbox/chat/ApprovalModePicker.tsx'
import { AttachmentChips } from '#/web/inbox/chat/AttachmentChips.tsx'
import { ModelPicker } from '#/web/inbox/chat/ModelPicker.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

export const ChatComposer = defineComponent({
  setup() {
    const inbox = useInbox()
    const composer = ref<HTMLTextAreaElement>()
    const composerContent = ref<HTMLElement>()
    const picker = ref<HTMLInputElement>()
    const fileDragTarget = shallowRef<Node>()
    const isFileDragOver = computed(() => Boolean(fileDragTarget.value) && !inbox.draftSending)

    function previewFileDrag(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = inbox.draftSending ? 'none' : 'copy'
      if (event.target instanceof Node) fileDragTarget.value = event.target
    }

    onUpdated(() => {
      // A removed attachment or control can lose its dragleave event.
      if (fileDragTarget.value?.isConnected === false) fileDragTarget.value = undefined
    })

    watch([composer, composerContent], ([element, content], _, onCleanup) => {
      if (!element || !content) return
      const autoSize = CSS.supports('field-sizing: content')
      function resize() {
        if (!element || !content) return
        if (!autoSize) {
          element.style.height = 'auto'
          element.style.height = `${element.scrollHeight}px`
        }
        content.style.height = `${element.scrollHeight}px`
      }
      const observer = new ResizeObserver(resize)
      observer.observe(element)
      const stop = watch(() => inbox.draft, resize, { flush: 'post', immediate: true })
      onCleanup(() => {
        observer.disconnect()
        stop()
      })
    })

    watch([() => inbox.navigation, () => inbox.activeWorkspaceId], async ([, workspaceId], [, previousWorkspaceId]) => {
      fileDragTarget.value = undefined
      if (inbox.selectedThreadId || workspaceId !== previousWorkspaceId) return
      await nextTick()
      composer.value?.focus()
    })

    return () => (
      <div class="composer-zone">
        {!!(inbox.live.approvals.length || inbox.error) && (
          <ScrollArea class="composer-notices">
            {inbox.live.approvals.map((approval) => (
              <ApprovalCard key={approval.id} approval={approval} onDecide={(accept) => void inbox.decideApproval(approval.id, accept)} />
            ))}
            {inbox.error && (
              <div class="error" role="alert">
                <CircleAlert size={16} />
                <span>{displayError(inbox.error)}</span>
                <button class="icon-button" aria-label={t('dismissError')} onClick={() => (inbox.error = null)}>
                  <X size={15} />
                </button>
              </div>
            )}
          </ScrollArea>
        )}
        <form
          class="composer"
          v-show={Boolean(inbox.activeWorkspaceId) && !inbox.showArchived}
          onDragenter={previewFileDrag}
          onDragover={previewFileDrag}
          onDragleave={(event) => {
            if (event.target === fileDragTarget.value) fileDragTarget.value = undefined
          }}
          onDrop={(event) => {
            fileDragTarget.value = undefined
            if (!event.dataTransfer?.files.length) return
            event.preventDefault()
            inbox.attachFiles(Array.from(event.dataTransfer.files))
          }}
          onSubmit={(event) => {
            event.preventDefault()
            void inbox.sendMessage()
          }}
        >
          {isFileDragOver.value && (
            <div class="composer-drop-hint">{t('dropAttachments')}</div>
          )}
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              const input = event.currentTarget as HTMLInputElement
              inbox.attachFiles(Array.from(input.files ?? []))
              input.value = ''
            }}
          />
          {inbox.draftFiles.length > 0 && (
            <AttachmentChips names={inbox.draftFiles.map((file) => attachmentName(file.name))} onRemove={inbox.removeAttachment} />
          )}
          <ScrollArea class="composer-scroll" renderViewport={({ viewport, content }) => (
            <>
              <textarea
                ref={(value) => {
                  composer.value = value instanceof HTMLTextAreaElement ? value : undefined
                  viewport(value)
                }}
                class="scroll-area-viewport"
                rows={1}
                enterkeyhint="send"
                maxlength={32000}
                readonly={inbox.draftSending}
                aria-label={t('messageText')}
                placeholder={t('messagePlaceholder')}
                value={inbox.draft}
                onInput={(event) => (inbox.draft = (event.target as HTMLTextAreaElement).value)}
                onPaste={(event) => {
                  if (!event.clipboardData?.files.length) return
                  event.preventDefault()
                  inbox.attachFiles(Array.from(event.clipboardData.files))
                }}
                onKeydown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
                    event.preventDefault()
                    void inbox.sendMessage()
                  }
                }}
              />
              <span class="composer-scroll-content" aria-hidden="true" ref={(value) => {
                composerContent.value = value instanceof HTMLElement ? value : undefined
                content(value)
              }} />
            </>
          )} />
          <div class="composer-toolbar">
            <button
              type="button"
              class="icon-button attach-button"
              aria-label={t('attachFiles')}
              title={t('attachFiles')}
              disabled={inbox.draftSending}
              onClick={() => picker.value?.click()}
            >
              <Paperclip size={18} aria-hidden="true" />
            </button>
            <ModelPicker />
            <div class="composer-actions">
              <ApprovalModePicker />
              {inbox.active ? (
                <button
                  class="send-button stop"
                  type="button"
                  aria-label={t('stopReply')}
                  title={t('stopReply')}
                  onClick={() => void inbox.interruptThread()}
                >
                  <Square size={15} fill="currentColor" />
                </button>
              ) : (
                <button
                  class="send-button"
                  type="submit"
                  aria-label={t('sendMessage')}
                  title={t('sendMessage')}
                  disabled={!inbox.canSend}
                >
                  <ArrowUp size={20} />
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    )
  },
})
