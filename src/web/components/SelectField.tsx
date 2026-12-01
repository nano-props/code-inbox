import { Check, ChevronDown } from '@lucide/vue'
import { defineComponent } from 'vue'
import {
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
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

interface SelectFieldProps {
  id: string
  label: string
  value: string
  placeholder?: string
  options: readonly { id: string; label: string; disabled?: boolean; status?: string }[]
  onChange: (value: unknown) => void
}

export const SelectField = defineComponent<SelectFieldProps>({
  props: ['id', 'label', 'value', 'placeholder', 'options', 'onChange'],
  setup(props) {
    return () => (
      <div class="settings-row">
        <span id={props.id}>{props.label}</span>
        <SelectRoot modelValue={props.value} onUpdate:modelValue={props.onChange}>
          <SelectTrigger class="flex min-w-28 items-center justify-between gap-[0.65rem] rounded-md border border-input-edge bg-control px-2 py-[0.23rem] shadow-inbox-xs [&:hover]:bg-control-hover" aria-labelledby={props.id}>
            <SelectValue placeholder={props.placeholder} />
            <SelectIcon asChild>
              <ChevronDown class="text-muted" size={14} />
            </SelectIcon>
          </SelectTrigger>
          <SelectPortal>
            <SelectContent class="select-menu" position="popper" align="end" sideOffset={4}>
              <ScrollArea class="menu-scroll max-h-[max(0px,_calc(var(--reka-select-content-available-height,_100dvh)_-_0.4rem_-_2px))]" renderViewport={({ viewport, content }) => (
                <SelectViewport ref={viewport} class="scroll-area-viewport">
                  <div ref={content}>
                    {props.options.map((item) => (
                      <SelectItem class="select-item data-disabled:text-muted" value={item.id} key={item.id} disabled={item.disabled}>
                        <SelectItemIndicator>
                          <Check size={14} />
                        </SelectItemIndicator>
                        <SelectItemText>
                          {item.label}
                          {item.status && <span class="ms-3 text-inbox-xs text-muted">{item.status}</span>}
                        </SelectItemText>
                      </SelectItem>
                    ))}
                  </div>
                </SelectViewport>
              )} />
            </SelectContent>
          </SelectPortal>
        </SelectRoot>
      </div>
    )
  },
})
