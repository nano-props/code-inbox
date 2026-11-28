import { defineComponent } from 'vue'
import { Check, ChevronDown, Settings, X } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  SelectContent,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui'
import { modes, palettes, usePreferences } from '../stores/preferences.ts'

interface SettingSelectProps {
  id: string
  label: string
  value: string
  options: readonly { id: string; label: string }[]
  onChange: (value: unknown) => void
}

const SettingSelect = defineComponent<SettingSelectProps>({
  props: ['id', 'label', 'value', 'options', 'onChange'],
  setup(props) {
    return () => (
      <div class="settings-row">
        <span id={props.id}>{props.label}</span>
        <SelectRoot modelValue={props.value} onUpdate:modelValue={props.onChange}>
          <SelectTrigger class="select-control" aria-labelledby={props.id}>
            <SelectValue />
            <SelectIcon asChild>
              <ChevronDown size={14} />
            </SelectIcon>
          </SelectTrigger>
          <SelectPortal>
            <SelectContent class="select-menu" position="popper" align="end" sideOffset={4}>
              <SelectViewport>
                {props.options.map((item) => (
                  <SelectItem class="select-item" value={item.id} key={item.id}>
                    <SelectItemIndicator>
                      <Check size={14} />
                    </SelectItemIndicator>
                    <SelectItemText>{item.label}</SelectItemText>
                  </SelectItem>
                ))}
              </SelectViewport>
            </SelectContent>
          </SelectPortal>
        </SelectRoot>
      </div>
    )
  },
})

export const AppearanceSettings = defineComponent({
  setup() {
    const preferences = usePreferences()
    return () => (
      <DialogRoot>
        <DialogTrigger asChild>
          <button class="icon-button" type="button" title="Settings" aria-label="Settings">
            <Settings size={16} />
          </button>
        </DialogTrigger>
        <DialogPortal>
          <DialogOverlay class="settings-overlay" />
          <DialogContent class="settings">
            <header class="settings-heading">
              <DialogTitle>Settings</DialogTitle>
              <DialogClose class="icon-button" aria-label="Close settings">
                <X size={17} />
              </DialogClose>
            </header>
            <DialogDescription class="sr-only">Choose a theme and appearance for Codex Inbox.</DialogDescription>
            <div class="settings-body">
              <SettingSelect
                id="settings-palette"
                label="Theme preset"
                value={preferences.palette}
                options={palettes}
                onChange={preferences.setPalette}
              />
              <SettingSelect
                id="settings-appearance"
                label="Appearance"
                value={preferences.mode}
                options={modes}
                onChange={preferences.setMode}
              />
            </div>
          </DialogContent>
        </DialogPortal>
      </DialogRoot>
    )
  },
})
