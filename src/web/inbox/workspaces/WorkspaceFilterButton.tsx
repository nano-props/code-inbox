import { List, ListFilter } from '@lucide/vue'
import { TooltipContent, TooltipPortal, TooltipProvider, TooltipRoot, TooltipTrigger } from 'reka-ui'
import { defineComponent } from 'vue'
import { t } from '#/web/i18n/index.ts'

export const WorkspaceFilterButton = defineComponent({
  inheritAttrs: false,
  props: { currentOnly: Boolean, hasCurrentWorkspace: Boolean },
  emits: ['toggle'],
  setup(props, { attrs, emit }) {
    return () => {
      const statusKey = !props.currentOnly ? 'allWorkspaces'
        : props.hasCurrentWorkspace ? 'currentWorkspaceOnly' : 'workspaceFilterPending'
      const status = t(statusKey)
      const Icon = props.currentOnly ? ListFilter : List

      return (
        <TooltipProvider delayDuration={350} disableHoverableContent>
          <TooltipRoot>
            <TooltipTrigger asChild>
              <button
                {...attrs}
                class={['icon-button aria-pressed:[&:not(:hover:enabled)]:bg-accent-selection aria-pressed:[&:not(:hover:enabled)]:text-accent-text', attrs.class]}
                type="button"
                aria-label={t('filterWorkspaces')}
                aria-description={status}
                aria-pressed={props.currentOnly}
                onClick={() => emit('toggle')}
              >
                <Icon size={16} aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipPortal>
              <TooltipContent side="bottom" sideOffset={4} class="workspace-tooltip">
                {status}
              </TooltipContent>
            </TooltipPortal>
          </TooltipRoot>
        </TooltipProvider>
      )
    }
  },
})
