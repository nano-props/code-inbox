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
import { t } from '../i18n/index.ts'
import { useInbox } from '../stores/inbox.ts'

const modes = [
  { policy: 'on-request', label: 'askForApproval', description: 'askForApprovalDescription' },
  { policy: 'never', label: 'skipApprovalPrompts', description: 'skipApprovalPromptsDescription' },
] as const

export const ApprovalModePicker = defineComponent({
  setup() {
    const inbox = useInbox()

    return () => {
      const policy = inbox.approvalPolicy
      const mode = t(policy === 'never' ? 'skipApprovalPrompts' : 'askForApproval')
      const label = t('approvalModeValue', { mode })
      return (
        <DropdownMenuRoot>
          <DropdownMenuTrigger asChild>
            <button
              class="composer-option-trigger composer-approval-trigger"
              type="button"
              data-policy={policy}
              aria-label={label}
              title={label}
              disabled={inbox.active || inbox.draftSending || inbox.loading}
            >
              <Shield size={14} aria-hidden="true" />
              <span>{mode}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent class="sidebar-action-menu composer-option-menu composer-approval-menu" side="top" sideOffset={8}>
              <DropdownMenuLabel class="composer-option-menu-label">{t('workspaceApprovalMode')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                aria-label={t('workspaceApprovalMode')}
                modelValue={policy}
                onUpdate:modelValue={(value) => {
                  if (value === 'on-request' || value === 'never') inbox.setApprovalPolicy(value)
                }}
              >
                {modes.map(({ policy, label, description }) => (
                  <DropdownMenuRadioItem class="select-item approval-mode-item" value={policy} key={policy}>
                    <DropdownMenuItemIndicator><Check size={14} aria-hidden="true" /></DropdownMenuItemIndicator>
                    <span>{t(label)}</span>
                    <span class="approval-mode-description">{t(description)}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      )
    }
  },
})
