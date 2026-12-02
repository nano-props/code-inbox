import { X } from '@lucide/vue'
import { defineComponent, watch } from 'vue'
import type { PropType } from 'vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import { backendIds, backendNames, isBackendId } from '#/shared/backends.ts'
import type { Workspace } from '#/shared/workspaces.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { SelectField } from '#/web/components/SelectField.tsx'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { t } from '#/web/i18n/index.ts'

export const WorkspaceDetailsDialog = defineComponent({
  props: {
    workspace: { type: Object as PropType<Workspace>, required: true },
    name: { type: String, required: true },
    open: Boolean,
  },
  emits: ['close', 'closed'],
  setup(props, { emit }) {
    const inbox = useInbox()

    watch(() => props.open, (open, _, onCleanup) => {
      if (!open) return
      const read = new AbortController()
      onCleanup(() => read.abort())
      void inbox.refreshBackendAvailability(read.signal)
    }, { immediate: true })

    return () => {
      const { workspace } = props
      const agent = inbox.workspaceAgent(workspace.id)
      const agentName = agent && backendNames[agent]
      const preferredAgent = inbox.workspaceAgentPreference(workspace.id)
      return (
        <DialogRoot
          open={props.open}
          onUpdate:open={(open) => { if (!open) emit('close') }}
        >
          <DialogPortal>
            <DialogOverlay class="settings-overlay" />
            <DialogContent
              class="settings"
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                emit('closed')
              }}
            >
              <header class="settings-heading">
                <DialogTitle>{t('workspaceDetails')}</DialogTitle>
                <DialogClose asChild>
                  <button class="icon-button" type="button" aria-label={t('closeWorkspaceDetails')}>
                    <X size={17} aria-hidden="true" />
                  </button>
                </DialogClose>
              </header>
              <ScrollArea>
                <DialogDescription as="dl" class="grid gap-3 p-[0.85rem] text-ui">
                  <div>
                    <dt class="mb-1 text-muted">{t('workspaceName')}</dt>
                    <dd class="wrap-anywhere">{props.name}</dd>
                  </div>
                  <div>
                    <dt class="mb-1 text-muted">{t('workspaceDirectory')}</dt>
                    <dd class="wrap-anywhere"><code class="block rounded-md border border-line bg-muted-surface px-[0.55rem] py-[0.42rem] whitespace-pre-wrap" title={workspace.path}>{workspace.displayPath ?? workspace.path}</code></dd>
                  </div>
                </DialogDescription>
                <div class="border-t border-line px-[0.85rem] py-1">
                  <SelectField
                    id={`workspace-agent-${workspace.id}`}
                    label={t('workspaceAgent')}
                    value={preferredAgent ?? ''}
                    placeholder={t('selectAgent')}
                    options={backendIds.map((id) => {
                      const installed = inbox.backendAvailability?.[id] === true
                      return { id, label: backendNames[id], disabled: !installed, status: installed ? undefined : t('agentNotInstalled') }
                    })}
                    onChange={(value) => { if (isBackendId(value)) void inbox.setWorkspaceAgent(workspace.id, value) }}
                  />
                  {agentName && preferredAgent !== agent && (
                    <p class="pb-2 text-inbox-xs text-muted">{t('workspaceAgentFallback', { agent: agentName })}</p>
                  )}
                </div>
              </ScrollArea>
            </DialogContent>
          </DialogPortal>
        </DialogRoot>
      )
    }
  },
})
