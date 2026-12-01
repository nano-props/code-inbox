import { displayError, t } from '#/web/i18n/index.ts'
import { computed, defineComponent, nextTick, onUpdated, ref, shallowRef, watch } from 'vue'
import { ArrowUp, CircleAlert, Paperclip, Square, X } from '@lucide/vue'
import { attachmentName } from '#/shared/attachments.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { ApprovalCard } from '#/web/inbox/chat/ApprovalCard.tsx'
import { ApprovalModePicker } from '#/web/inbox/chat/ApprovalModePicker.tsx'
import { AttachmentChips } from '#/web/inbox/chat/AttachmentChips.tsx'
import { ModelPicker } from '#/web/inbox/chat/ModelPicker.tsx'
import { useComposerShortcuts } from '#/web/inbox/chat/useComposerShortcuts.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

export const ChatComposer = defineComponent({
  props: { chatVisible: Boolean },
  setup(props) {
    const inbox = useInbox()
    const shortcuts = useComposerShortcuts(inbox)
    const showForm = computed(() => props.chatVisible && Boolean(inbox.activeWorkspaceId) && !inbox.showArchived)
    const connectionNotice = computed(() => {
      if (inbox.connection === 'offline') return t('refreshToSend')
      if (inbox.connection === 'connecting') return t('connecting')
      if (inbox.awaitingLiveSync && !inbox.threadHistoryError) return t('loadingThread')
    })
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
      <div class="mx-auto w-[min(calc(100%-2*var(--transcript-inset)),53rem)] pt-2 pb-[max(0.9rem,env(safe-area-inset-bottom))]">
        {!!(inbox.live.approvals.length || inbox.error) && (
          <ScrollArea class="max-h-[min(22rem,40dvh)]">
            {inbox.live.approvals.map((approval) => (
              <ApprovalCard key={approval.id} approval={approval} onDecide={(accept) => void inbox.decideApproval(approval.id, accept)} />
            ))}
            {inbox.error && (
              <div class="mb-2 flex items-center gap-[0.4rem] rounded-panel border border-danger-border bg-danger-surface px-[0.65rem] py-[0.55rem] text-ui text-danger-text" role="alert">
                <CircleAlert class="flex-none" size={16} />
                <span class="flex-1 wrap-anywhere">{displayError(inbox.error)}</span>
                <button class="icon-button size-[1.55rem]" aria-label={t('dismissError')} onClick={() => (inbox.error = null)}>
                  <X size={15} />
                </button>
              </div>
            )}
          </ScrollArea>
        )}
        {showForm.value && <form
          class={[
            'composer relative flex flex-col gap-[0.35rem] rounded-panel bg-overlay p-[0.42rem] shadow-inbox-md',
            'border border-[color:color-mix(in_srgb,var(--border)_70%,transparent)]',
          ]}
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
          onSubmit={shortcuts.onSubmit}
        >
          {isFileDragOver.value && (
            <div class={[
              'composer-drop-hint pointer-events-none absolute inset-1 z-2 flex items-center justify-center border-2 border-dashed border-action-primary p-2 text-center text-inbox-xs font-medium text-ink',
              'rounded-[calc(var(--radius)-0.25rem)] bg-[color:color-mix(in_srgb,var(--goblin-surface-overlay)_90%,transparent)]',
            ]}>{t('dropAttachments')}</div>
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
          <ScrollArea renderViewport={({ viewport, content }) => (
            <>
              <textarea
                ref={(value) => {
                  composer.value = value instanceof HTMLTextAreaElement ? value : undefined
                  viewport(value)
                }}
                class="scroll-area-viewport field-sizing-content max-h-[min(14rem,28dvh)] min-h-[2.35rem] w-full min-w-0 resize-none overflow-y-auto py-[0.35rem] ps-[0.4rem] pe-[calc(0.4rem+var(--scrollbar-size))] text-inbox-base"
                rows={1}
                enterkeyhint="send"
                maxlength={32000}
                readonly={inbox.draftSending}
                aria-label={t('messageText')}
                placeholder={t('messagePlaceholder')}
                value={inbox.draft}
                onInput={shortcuts.onInput}
                onPointerdown={shortcuts.onPointerdown}
                onPaste={(event) => {
                  if (!event.clipboardData?.files.length) return
                  event.preventDefault()
                  inbox.attachFiles(Array.from(event.clipboardData.files))
                }}
                onKeydown={shortcuts.onKeydown}
              />
              <span class="absolute inset-be-0 start-0 w-px invisible" aria-hidden="true" ref={(value) => {
                composerContent.value = value instanceof HTMLElement ? value : undefined
                content(value)
              }} />
            </>
          )} />
          {connectionNotice.value && (
            <p class="px-[0.4rem] text-inbox-sm text-muted" role="status">
              {connectionNotice.value}
              {inbox.connection === 'offline' && (inbox.draft || inbox.draftFiles.length > 0) && <> {t('draftLostOnRefresh')}</>}
            </p>
          )}
          <div class="flex flex-wrap items-center gap-[0.35rem]">
            <button
              type="button"
              class="icon-button attach-button size-8"
              aria-label={t('attachFiles')}
              title={t('attachFiles')}
              disabled={inbox.draftSending}
              onClick={() => picker.value?.click()}
            >
              <Paperclip size={18} aria-hidden="true" />
            </button>
            <ModelPicker />
            <div class="contents compact:ms-auto compact:flex compact:max-w-full compact:items-center compact:gap-[inherit]">
              <ApprovalModePicker />
              {inbox.active ? (
                <button
                  class="send-button stop ms-auto"
                  type="button"
                  aria-label={t('stopReply')}
                  title={t('stopReply')}
                  onClick={() => void inbox.interruptThread()}
                >
                  <Square size={15} fill="currentColor" />
                </button>
              ) : (
                <button
                  class="send-button ms-auto"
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
        </form>}
      </div>
    )
  },
})
