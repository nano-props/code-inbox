import { Download, LoaderCircle, X } from '@lucide/vue'
import type { FunctionalComponent, Ref } from 'vue'
import type { WorkspaceFileTextPreview } from '#/shared/workspace-files.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { displayError, t } from '#/web/i18n/index.ts'

export type FilePreview = WorkspaceFileTextPreview | { imageUrl: string }

interface WorkspaceFilePreviewProps {
  path: string
  content?: FilePreview
  error?: Error
  headingRef: Ref<HTMLElement | undefined>
  onDownload: () => void
  onClose: () => void
  onImageError: (content: FilePreview) => void
}

export const WorkspaceFilePreview: FunctionalComponent<WorkspaceFilePreviewProps> = (props) => {
  function renderPreviewContent() {
    const error = props.error
    if (error) return <p class="workspace-files-empty" role="alert">{displayError(error)}</p>

    const content = props.content
    if (!content) {
      return <p class="workspace-files-empty" role="status"><LoaderCircle size={18} class="file-spin" />{t('workspaceFilesLoading')}</p>
    }
    if ('imageUrl' in content) {
      return (
        <div class="flex-1 min-h-0 p-3">
          <img class="block size-full object-scale-down" key={content.imageUrl} src={content.imageUrl} alt={props.path.split('/').at(-1) ?? props.path} onError={() => props.onImageError(content)} />
        </div>
      )
    }
    return <>
      {content.truncated && <p class="workspace-files-status" role="status">{t('workspaceFilePreviewTruncated')}</p>}
      {content.text ? (
        <ScrollArea class="workspace-file-scroll flex-1" orientation="both">
          <pre class="p-3 font-code text-inbox-sm [tab-size:4]">{content.text}</pre>
        </ScrollArea>
      ) : <p class="workspace-files-empty">{t('workspaceFileEmpty')}</p>}
    </>
  }

  return (
    <section class="flex min-h-0 min-w-0 flex-col border-s border-s-line bg-canvas compact:border-s-0 compact:border-bs compact:border-bs-edge" aria-label={t('workspaceFilePreview')}>
      <header class="flex min-h-[2.35rem] flex-none items-center gap-1 border-be border-be-line bg-navigation py-[0.15rem] pr-[0.45rem] pl-3">
        <h3 class="min-w-0 flex-1 overflow-hidden font-code text-inbox-sm text-ellipsis whitespace-pre" ref={props.headingRef} tabindex={-1} title={props.path}>{props.path}</h3>
        <button class="icon-button" type="button" title={t('workspaceFileDownload')}
          aria-label={t('workspaceFileDownload')} onClick={props.onDownload}><Download size={15} /></button>
        <button class="icon-button" type="button" title={t('workspaceFilePreviewClose')}
          aria-label={t('workspaceFilePreviewClose')} onClick={props.onClose}><X size={16} /></button>
      </header>
      {renderPreviewContent()}
    </section>
  )
}
WorkspaceFilePreview.props = ['path', 'content', 'error', 'headingRef', 'onDownload', 'onClose', 'onImageError']
