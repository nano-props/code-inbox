import { displayError, t } from '../i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import { ArrowUp, CircleAlert, Paperclip, Square, X } from '@lucide/vue'
import { attachmentName } from '../../shared/attachments.ts'
import { useInbox } from '../stores/inbox.ts'
import { AttachmentChips } from './AttachmentChips.tsx'
import { ScrollArea } from './ScrollArea.tsx'

export const ChatComposer = defineComponent({
  setup() {
    const inbox = useInbox()
    const composer = ref<HTMLTextAreaElement>()
    const picker = ref<HTMLInputElement>()

    watch(composer, (element, _, onCleanup) => {
      if (!element || CSS.supports('field-sizing: content')) return
      function resize() {
        if (!element) return
        element.style.height = 'auto'
        element.style.height = `${element.scrollHeight}px`
      }
      let width = 0
      const observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width === width) return
        width = entry.contentRect.width
        resize()
      })
      observer.observe(element)
      const stop = watch(() => inbox.draft, resize, { flush: 'post', immediate: true })
      onCleanup(() => {
        observer.disconnect()
        stop()
      })
    })

    watch([() => inbox.navigation, () => inbox.activeWorkspaceId], async ([, workspaceId], [, previousWorkspaceId]) => {
      if (inbox.selectedId || workspaceId !== previousWorkspaceId) return
      await nextTick()
      composer.value?.focus()
    })

    return () => (
      <div class="composer-zone">
        {inbox.live.approvals.map((approval) => (
          <div class="approval" key={approval.id}>
            <strong>{approval.kind ? t(approval.kind) : approval.title}</strong>
            {approval.reason && <p>{approval.reason}</p>}
            {approval.command && (
              <ScrollArea orientation="horizontal">
                <pre>{approval.command}</pre>
              </ScrollArea>
            )}
            <div class="approval-actions">
              <button class="quiet-button" onClick={() => void inbox.decide(approval.id, false)}>
                {t('decline')}
              </button>
              <button class="small-primary" onClick={() => void inbox.decide(approval.id, true)}>
                {t('allowOnce')}
              </button>
            </div>
          </div>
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
        <form
          class="composer"
          v-show={Boolean(inbox.activeWorkspaceId) && !inbox.showArchived}
          onDragover={(event) => {
            if (!event.dataTransfer?.types.includes('Files')) return
            event.preventDefault()
            event.dataTransfer.dropEffect = inbox.sending ? 'none' : 'copy'
          }}
          onDrop={(event) => {
            if (!event.dataTransfer?.files.length) return
            event.preventDefault()
            inbox.attachFiles(Array.from(event.dataTransfer.files))
          }}
          onSubmit={(event) => {
            event.preventDefault()
            void inbox.send()
          }}
        >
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
          <textarea
            ref={composer}
            rows={1}
            enterkeyhint="send"
            maxlength={32000}
            aria-label={t('messageCodex')}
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
                void inbox.send()
              }
            }}
          />
          <div class="composer-toolbar">
            <button
              type="button"
              class="icon-button attach-button"
              aria-label={t('attachFiles')}
              title={t('attachFiles')}
              disabled={inbox.sending}
              onClick={() => picker.value?.click()}
            >
              <Paperclip size={18} aria-hidden="true" />
            </button>
            {inbox.active ? (
              <button
                class="send-button stop"
                type="button"
                aria-label={t('stopReply')}
                title={t('stopReply')}
                onClick={() => void inbox.interrupt()}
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
        </form>
      </div>
    )
  },
})
