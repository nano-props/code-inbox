import { ChevronRight, Download, File, Folder, FolderTree, Link, LoaderCircle, RefreshCw, Trash2, X } from '@lucide/vue'
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogPortal,
  DialogOverlay,
  DialogRoot,
  DialogTitle,
  TreeItem,
  TreeRoot,
  TreeVirtualizer,
} from 'reka-ui'
import { defineComponent, nextTick, onBeforeUnmount, onMounted, watch, ref, shallowRef } from 'vue'
import type { PropType } from 'vue'
import type { Workspace } from '#/shared/workspaces.ts'
import { AppError } from '#/shared/errors.ts'
import type { WorkspaceFile, WorkspaceFileTextPreview } from '#/shared/workspace-files.ts'
import { api } from '#/web/api-client.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { SidebarActionItem, SidebarActionMenu } from '#/web/components/SidebarActionMenu.tsx'
import { useWorkspaceFileTree } from '#/web/inbox/workspaces/workspace-file-tree.ts'
import { asError, displayError, t } from '#/web/i18n/index.ts'
import './workspace-files.css'

interface TreeRow {
  level: number
  value: WorkspaceFile
  bind: { 'aria-setsize': number; 'aria-posinset': number }
}

type DeleteTarget = {
  node: WorkspaceFile
  trigger: HTMLButtonElement | null
}

function nodeKey(node?: WorkspaceFile) {
  return node?.path ?? ''
}

const fileStatusClass = 'workspace-files-status border-be border-be-line bg-warning-surface px-3 py-[0.35rem] text-inbox-xs text-warning-text'
const emptyFilesClass = 'flex flex-1 items-center justify-center gap-2 p-5 text-center text-inbox-sm text-muted'

export const WorkspaceFilesDialog = defineComponent({
  props: {
    workspace: { type: Object as PropType<Workspace>, required: true },
    name: { type: String, required: true },
    open: Boolean,
  },
  emits: ['close', 'closed'],
  setup(props, { emit }) {
    const workspaceId = props.workspace.id
    const tree = useWorkspaceFileTree(workspaceId)
    const viewport = ref<HTMLDivElement>()
    const closeButton = ref<HTMLButtonElement>()
    const previewHeading = ref<HTMLElement>()
    const restoringScroll = ref(true)
    const preview = shallowRef<WorkspaceFileTextPreview | { imageUrl: string }>()
    const previewError = shallowRef<Error>()
    const deleteTarget = shallowRef<DeleteTarget>()
    const deleteOpen = ref(false)
    const deleting = ref(false)
    const deleteError = shallowRef<Error>()
    let previewRequest: AbortController | undefined
    let menuHandoffPath: string | undefined

    onMounted(async () => {
      if (tree.saved.previewPath) void openFile(tree.saved.previewPath, false)
      await tree.refresh()
      await nextTick()
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (viewport.value) viewport.value.scrollTop = tree.saved.scrollTop
        restoringScroll.value = false
      }))
    })
    onBeforeUnmount(() => {
      deleteTarget.value = undefined
      clearPreview()
    })

    watch(() => tree.saved.previewPath, (path) => {
      if (path === null) clearPreview()
    })

    async function openFile(path: string, focus = true) {
      if (deleting.value) return
      clearPreview()
      const request = new AbortController()
      previewRequest = request
      tree.saved.previewPath = path
      if (focus) tree.saved.selectedPath = path
      if (focus) void nextTick(() => previewHeading.value?.focus())
      try {
        const content = await api.previewWorkspaceFile(workspaceId, path, request.signal)
        if (!request.signal.aborted) {
          preview.value = content instanceof Blob ? { imageUrl: URL.createObjectURL(content) } : content
        }
      } catch (cause) {
        if (!request.signal.aborted) previewError.value = asError(cause)
      }
    }

    function releasePreviewContent() {
      if (preview.value && 'imageUrl' in preview.value) URL.revokeObjectURL(preview.value.imageUrl)
      preview.value = undefined
    }

    function clearPreview() {
      previewRequest?.abort()
      previewRequest = undefined
      releasePreviewContent()
      previewError.value = undefined
    }

    function closePreview() {
      tree.saved.previewPath = null
      void nextTick(() => {
        const selected = viewport.value?.querySelector<HTMLElement>('[role="treeitem"][data-selected]')
        const target = selected ?? closeButton.value
        target?.focus()
      })
    }

    function refresh() {
      void tree.refresh()
      if (tree.saved.previewPath) void openFile(tree.saved.previewPath, false)
    }

    function restoreDeleteFocus(event: Event) {
      event.preventDefault()
      if (deleteOpen.value) return
      const trigger = deleteTarget.value?.trigger
      deleteTarget.value = undefined
      const focus = trigger?.isConnected ? trigger : closeButton.value
      focus?.focus()
    }

    function confirmDelete(node: WorkspaceFile, trigger: HTMLButtonElement | null) {
      if (deleteTarget.value) return
      tree.saved.selectedPath = node.path
      menuHandoffPath = node.path
      deleteError.value = undefined
      deleteTarget.value = { node, trigger }
      deleteOpen.value = true
    }

    async function deleteFile() {
      const target = deleteTarget.value
      if (!target || !deleteOpen.value || deleting.value) return
      const { node } = target
      deleting.value = true
      try {
        await api.deleteWorkspaceFile(workspaceId, node.path)
        if (deleteTarget.value !== target) return
        target.trigger = null
        if (tree.saved.previewPath === node.path) tree.saved.previewPath = null
      } catch (cause) {
        if (deleteTarget.value === target) deleteError.value = asError(cause)
      } finally {
        if (deleteTarget.value === target) {
          deleting.value = false
          deleteOpen.value = false
          void tree.refreshParent(node.path)
          if (deleteError.value && tree.saved.previewPath === node.path) void openFile(node.path, false)
        }
      }
    }

    function download(path: string) {
      const link = document.createElement('a')
      link.href = api.workspaceFileDownload(workspaceId, path)
      link.target = '_blank'
      link.rel = 'noopener'
      link.download = path.split('/').at(-1) ?? path
      link.click()
    }

    function fileRow({ item }: { item: TreeRow }) {
      const { value: node, level } = item
      const directory = node.kind === 'directory'
      const expanded = tree.saved.expandedPaths.includes(node.path)
      const loading = directory && tree.loading.has(node.path)
      const readError = directory && expanded && tree.readErrors.has(node.path)
      const trigger = ref<HTMLButtonElement | null>(null)
      return (
        <TreeItem
          key={node.path}
          asChild
          value={node}
          level={level}
          aria-setsize={item.bind['aria-setsize']}
          aria-posinset={item.bind['aria-posinset']}
          aria-label={node.name}
          aria-busy={loading || undefined}
          class="workspace-file-row flex w-full h-[30px] items-center gap-[0.4rem] pe-[0.45rem] cursor-pointer text-ui select-none"
          style={{ paddingInlineStart: `calc(0.55rem + min(${level - 1}, 18) * 0.75rem)` }}
          onSelect={(event) => {
            const original = event.detail.originalEvent
            if (original instanceof KeyboardEvent && original.key === 'Enter' && !directory) {
              void openFile(node.path)
            }
          }}
        >
          <div onDblclick={() => { if (!directory) void openFile(node.path) }}>
            <span class="workspace-file-chevron grid w-3.5 place-items-center" aria-hidden="true">
              {loading ? <LoaderCircle class="file-spin" size={12} /> : directory ? <ChevronRight size={13} /> : null}
            </span>
            {directory ? <Folder size={15} aria-hidden="true" /> : node.kind === 'link'
              ? <Link size={14} aria-hidden="true" /> : <File size={14} aria-hidden="true" />}
            <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-pre" title={node.name}>{node.name}</span>
            {readError && <span class="text-warning-text font-bold" role="status" title={displayError(tree.readErrors.get(node.path)!)}>!</span>}
            {!directory && (
              <div class="workspace-file-actions" onClick={(event) => event.stopPropagation()}
                onDblclick={(event) => event.stopPropagation()} onKeydown={(event) => event.stopPropagation()}>
                <SidebarActionMenu label={t('workspaceFileActions', { name: node.name })} triggerRef={trigger}
                  onCloseAutoFocus={(event) => {
                    if (menuHandoffPath !== node.path) return
                    menuHandoffPath = undefined
                    event.preventDefault()
                  }}>
                  <SidebarActionItem icon={<File />} label={t('workspaceFileOpen')} onSelect={() => {
                    menuHandoffPath = node.path
                    void openFile(node.path)
                  }} />
                  <SidebarActionItem icon={<Download />} label={t('workspaceFileDownload')} onSelect={() => download(node.path)} />
                  <SidebarActionItem
                    icon={<Trash2 />}
                    label={t('workspaceFileDelete')}
                    destructive
                    onSelect={() => confirmDelete(node, trigger.value)}
                  />
                </SidebarActionMenu>
              </div>
            )}
          </div>
        </TreeItem>
      )
    }

    function renderPreviewContent(path: string) {
      const error = previewError.value
      if (error) return <p class={emptyFilesClass} role="alert">{displayError(error)}</p>

      const content = preview.value
      if (!content) {
        return <p class={emptyFilesClass} role="status"><LoaderCircle size={18} class="file-spin" />{t('workspaceFilesLoading')}</p>
      }
      if ('imageUrl' in content) {
        return (
          <div class="flex-1 min-h-0 p-3">
            <img class="block size-full object-scale-down" key={content.imageUrl} src={content.imageUrl} alt={path.split('/').at(-1) ?? path} onError={() => {
              if (preview.value !== content) return
              releasePreviewContent()
              previewError.value = new AppError('workspaceFileImageDecodeFailed')
            }} />
          </div>
        )
      }
      return <>
        {content.truncated && <p class={fileStatusClass} role="status">{t('workspaceFilePreviewTruncated')}</p>}
        {content.text ? (
          <ScrollArea class="workspace-file-scroll flex-1" orientation="both">
            <pre class="p-3 font-code text-inbox-sm [tab-size:4]">{content.text}</pre>
          </ScrollArea>
        ) : <p class={emptyFilesClass}>{t('workspaceFileEmpty')}</p>}
      </>
    }

    return () => {
      const previewPath = tree.saved.previewPath
      const listing = tree.root.value
      const failure = tree.readErrors.get('')
      const busy = tree.loading.size > 0
      return (
        <DialogRoot open={props.open} onUpdate:open={(open) => { if (!open && !deleting.value) emit('close') }}>
          <DialogPortal>
            <DialogOverlay class="settings-overlay" />
            <DialogContent class="settings h-[min(calc(100dvh-2rem),40rem)] w-[min(calc(100%-2rem),62rem)] compact:h-[calc(100dvh-1rem)] compact:w-[calc(100%-1rem)]" onCloseAutoFocus={(event) => {
              event.preventDefault()
              emit('closed')
            }}>
              <header class="settings-heading gap-2">
                <FolderTree class="flex-none text-accent-text" size={17} aria-hidden="true" />
                <DialogTitle class="flex-none">{t('workspaceFiles')}</DialogTitle>
                <DialogDescription asChild><p class="ms-1 min-w-0 flex-1 truncate text-inbox-sm text-muted" title={props.workspace.path}>{props.name}</p></DialogDescription>
                <button class="icon-button" type="button" title={t('workspaceFileRefresh')}
                  aria-label={t('workspaceFileRefresh')} disabled={tree.refreshing.value || deleting.value} onClick={() => refresh()}>
                  <RefreshCw size={16} class={busy ? 'file-spin' : undefined} />
                </button>
                <DialogClose asChild>
                  <button ref={closeButton} class="icon-button" type="button" aria-label={t('workspaceFilesClose')}>
                    <X size={17} />
                  </button>
                </DialogClose>
              </header>
              {deleteError.value && <p class={fileStatusClass} role="alert">{displayError(deleteError.value)}</p>}
              <div class={[
                'grid min-h-0 flex-1',
                previewPath ? 'grid-cols-[minmax(14rem,32%)_minmax(0,1fr)] compact:grid-cols-1 compact:grid-rows-[minmax(5rem,32%)_minmax(0,1fr)]' : 'grid-cols-1',
              ]}>
                <section class="workspace-files-browser flex min-h-0 min-w-0 flex-col bg-raised" aria-label={t('workspaceFileTree')} aria-busy={busy || undefined}>
                  {tree.status.value.stale && <p class={fileStatusClass} role="status">{t('workspaceFilesStale')}</p>}
                  {listing?.nodes.length ? (
                    <ScrollArea class="workspace-file-scroll flex-1" renderViewport={({ viewport: registerViewport, content }) => (
                      <TreeRoot
                        asChild
                        items={listing.nodes}
                        getKey={nodeKey}
                        getChildren={tree.children}
                        modelValue={{ path: tree.saved.selectedPath ?? '' }}
                        expanded={tree.saved.expandedPaths}
                        onUpdate:modelValue={(value) => { tree.saved.selectedPath = value?.path || null }}
                        onUpdate:expanded={tree.updateExpanded}
                        aria-label={t('workspaceFileTree')}
                      >
                        <div class="scroll-area-viewport overflow-x-hidden overflow-y-auto py-[0.3rem] pe-[var(--scrollbar-size)]" ref={(value) => {
                          viewport.value = value instanceof HTMLDivElement ? value : undefined
                          registerViewport(value)
                        }} onScroll={(event) => {
                          if (!restoringScroll.value) tree.saved.scrollTop = (event.currentTarget as HTMLElement).scrollTop
                        }}>
                          <TreeVirtualizer ref={content} estimateSize={30} textContent={(item) => item.name}>{fileRow}</TreeVirtualizer>
                        </div>
                      </TreeRoot>
                    )} />
                  ) : <div class={emptyFilesClass} role={failure && !listing ? 'alert' : 'status'}>
                    {busy && !listing ? <LoaderCircle size={18} class="file-spin" /> : <FolderTree size={18} />}
                    <span>{failure && !listing ? displayError(failure) : t(listing ? 'workspaceFilesEmpty' : 'workspaceFilesLoading')}</span>
                  </div>}
                  {tree.status.value.truncated && <p class={fileStatusClass} role="status">{t('workspaceFilesTruncated')}</p>}
                </section>
                {previewPath && (
                  <section class="flex min-h-0 min-w-0 flex-col border-s border-s-line bg-canvas compact:border-s-0 compact:border-bs compact:border-bs-edge" aria-label={t('workspaceFilePreview')}>
                    <header class="flex min-h-[2.35rem] flex-none items-center gap-1 border-be border-be-line bg-navigation py-[0.15rem] pr-[0.45rem] pl-3">
                      <h3 class="min-w-0 flex-1 overflow-hidden font-code text-inbox-sm text-ellipsis whitespace-pre" ref={previewHeading} tabindex={-1} title={previewPath}>{previewPath}</h3>
                      <button class="icon-button" type="button" title={t('workspaceFileDownload')}
                        aria-label={t('workspaceFileDownload')} onClick={() => download(previewPath)}><Download size={15} /></button>
                      <button class="icon-button" type="button" title={t('workspaceFilePreviewClose')}
                        aria-label={t('workspaceFilePreviewClose')} onClick={closePreview}><X size={16} /></button>
                    </header>
                    {renderPreviewContent(previewPath)}
                  </section>
                )}
              </div>
              <AlertDialogRoot open={deleteOpen.value} onUpdate:open={(open) => {
                if (!open && !deleting.value) deleteOpen.value = false
              }}>
                <AlertDialogPortal>
                  <AlertDialogOverlay class="settings-overlay" />
                  <AlertDialogContent class="settings" onCloseAutoFocus={restoreDeleteFocus}>
                    <header class="settings-heading"><AlertDialogTitle>{t('workspaceFileDelete')}</AlertDialogTitle></header>
                    <ScrollArea contentClass="workspace-form">
                      <AlertDialogDescription class="text-muted">{t('workspaceFileDeleteWarning')}</AlertDialogDescription>
                      <code class="wrap-anywhere whitespace-break-spaces">{deleteTarget.value?.node.path}</code>
                    </ScrollArea>
                    <footer class="workspace-form-actions flex-none border-t border-t-line px-[0.85rem] py-[0.55rem]">
                      <AlertDialogCancel asChild><button class="quiet-button" type="button" disabled={deleting.value}>{t('cancel')}</button></AlertDialogCancel>
                      <button class="small-primary destructive-button" type="button" aria-disabled={deleting.value || undefined} aria-busy={deleting.value || undefined}
                        onClick={() => void deleteFile()}>
                        {deleting.value && <LoaderCircle class="me-1.5 flex-none motion-safe:animate-spin" size={14} aria-hidden="true" />}
                        {t('workspaceFileDelete')}
                      </button>
                    </footer>
                  </AlertDialogContent>
                </AlertDialogPortal>
              </AlertDialogRoot>
            </DialogContent>
          </DialogPortal>
        </DialogRoot>
      )
    }
  },
})
