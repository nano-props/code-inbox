import { ChevronRight, Download, File, Folder, Link, LoaderCircle, Trash2 } from '@lucide/vue'
import { TreeItem } from 'reka-ui'
import { defineComponent, ref } from 'vue'
import type { PropType } from 'vue'
import type { WorkspaceFile } from '#/shared/workspace-files.ts'
import { SidebarActionItem, SidebarActionMenu } from '#/web/components/SidebarActionMenu.tsx'
import { displayError, t } from '#/web/i18n/index.ts'

export interface TreeRow {
  level: number
  value: WorkspaceFile
  bind: { 'aria-setsize': number; 'aria-posinset': number }
}

export const WorkspaceFileTreeRow = defineComponent({
  props: {
    item: { type: Object as PropType<TreeRow>, required: true },
    loading: Boolean,
    readError: Error,
    onOpen: { type: Function as PropType<(path: string) => void>, required: true },
    onDownload: { type: Function as PropType<(path: string) => void>, required: true },
    onDelete: { type: Function as PropType<(node: WorkspaceFile, trigger: HTMLButtonElement | null) => boolean>, required: true },
  },
  setup(props) {
    const trigger = ref<HTMLButtonElement | null>(null)
    let handingOffFocus = false
    return () => {
      const { value: node, level } = props.item
      const directory = node.kind === 'directory'
      const { loading, readError } = props
      return (
        <TreeItem
          key={node.path}
          asChild
          value={node}
          level={level}
          aria-setsize={props.item.bind['aria-setsize']}
          aria-posinset={props.item.bind['aria-posinset']}
          aria-label={node.name}
          aria-busy={loading || undefined}
          class="workspace-file-row flex w-full h-[30px] items-center gap-[0.4rem] pe-[0.45rem] cursor-pointer text-ui select-none"
          style={{ paddingInlineStart: `calc(0.55rem + min(${level - 1}, 18) * 0.75rem)` }}
          onSelect={(event) => {
            const original = event.detail.originalEvent
            if (original instanceof KeyboardEvent && original.key === 'Enter' && !directory) {
              props.onOpen(node.path)
            }
          }}
        >
          <div onDblclick={() => { if (!directory) props.onOpen(node.path) }}>
            <span class="workspace-file-chevron grid w-3.5 place-items-center" aria-hidden="true">
              {loading ? <LoaderCircle class="file-spin" size={12} /> : directory ? <ChevronRight size={13} /> : null}
            </span>
            {directory ? <Folder size={15} aria-hidden="true" /> : node.kind === 'link'
              ? <Link size={14} aria-hidden="true" /> : <File size={14} aria-hidden="true" />}
            <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-pre" title={node.name}>{node.name}</span>
            {readError && <span class="text-warning-text font-bold" role="status" title={displayError(readError)}>!</span>}
            {!directory && (
              <div class="workspace-file-actions" onClick={(event) => event.stopPropagation()}
                onDblclick={(event) => event.stopPropagation()} onKeydown={(event) => event.stopPropagation()}>
                <SidebarActionMenu label={t('workspaceFileActions', { name: node.name })} triggerRef={trigger}
                  onCloseAutoFocus={(event) => {
                    if (!handingOffFocus) return
                    handingOffFocus = false
                    event.preventDefault()
                  }}>
                  <SidebarActionItem icon={<File />} label={t('workspaceFileOpen')} onSelect={() => {
                    handingOffFocus = true
                    props.onOpen(node.path)
                  }} />
                  <SidebarActionItem icon={<Download />} label={t('workspaceFileDownload')} onSelect={() => props.onDownload(node.path)} />
                  <SidebarActionItem
                    icon={<Trash2 />}
                    label={t('workspaceFileDelete')}
                    destructive
                    onSelect={() => { handingOffFocus = props.onDelete(node, trigger.value) }}
                  />
                </SidebarActionMenu>
              </div>
            )}
          </div>
        </TreeItem>
      )
    }
  },
})
