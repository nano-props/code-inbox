import { Check, ChevronDown, Shield } from '@lucide/vue'
import {
  DropdownMenuContent,
  DropdownMenuItemIndicator,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui'
import { defineComponent } from 'vue'
import type { ApprovalMode } from '#/shared/threads.ts'
import { t } from '#/web/i18n/index.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { useInbox } from '#/web/inbox/inbox-store.ts'

const modes = {
  'on-request': { label: 'askForApproval', description: 'askForApprovalDescription' },
  never: { label: 'skipApprovalPrompts', description: 'skipApprovalPromptsDescription' },
  'full-access': { label: 'fullAccess', description: 'fullAccessDescription' },
} as const satisfies Record<ApprovalMode, { label: string; description: string }>

function isApprovalMode(value: unknown): value is ApprovalMode {
  return typeof value === 'string' && Object.hasOwn(modes, value)
}

export const ApprovalModePicker = defineComponent({
  setup() {
    const inbox = useInbox()

    return () => {
      const mode = inbox.approvalMode
      const modeLabel = t(modes[mode].label)
      const label = t('approvalModeValue', { mode: modeLabel })
      return (
        <DropdownMenuRoot>
          <DropdownMenuTrigger asChild>
            <button
              class="composer-option-trigger composer-approval-trigger max-w-full flex-none text-start wrap-anywhere compact:shrink"
              type="button"
              data-mode={mode}
              aria-label={label}
              title={label}
              disabled={inbox.active || inbox.draftSending || inbox.loadingThreadHistory}
            >
              <Shield size={14} aria-hidden="true" />
              <span>{modeLabel}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent class="composer-option-menu w-[min(16.5rem,_var(--reka-dropdown-menu-content-available-width))]" side="top" sideOffset={8}>
              <ScrollArea class="menu-scroll">
                <DropdownMenuLabel class="composer-option-menu-label">{t('workspaceApprovalMode')}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  aria-label={t('workspaceApprovalMode')}
                  modelValue={mode}
                  onUpdate:modelValue={(value) => {
                    if (isApprovalMode(value)) inbox.setApprovalMode(value)
                  }}
                >
                  {Object.entries(modes).map(([value, { label, description }]) => (
                    <DropdownMenuRadioItem class="select-item approval-mode-item" value={value} key={value} data-mode={value}>
                      <DropdownMenuItemIndicator><Check size={14} aria-hidden="true" /></DropdownMenuItemIndicator>
                      <span>{t(label)}</span>
                      <span class="block text-muted text-inbox-sm">{t(description)}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      )
    }
  },
})
