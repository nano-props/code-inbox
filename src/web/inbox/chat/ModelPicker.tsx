import { Check, ChevronDown } from '@lucide/vue'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemIndicator,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from 'reka-ui'
import { computed, defineComponent, ref, shallowRef, watch } from 'vue'
import type { ModelCatalog } from '#/shared/threads.ts'
import { api } from '#/web/api-client.ts'
import { t } from '#/web/i18n/index.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

const defaultOption = 'default'
const modelOption = (model: string) => `model:${model}`
const effortLabel = (effort: string) => effort === 'xhigh' ? 'XHigh' : effort.charAt(0).toUpperCase() + effort.slice(1)

export const ModelPicker = defineComponent({
  setup() {
    const inbox = useInbox()
    const open = ref(false)
    const catalog = shallowRef<ModelCatalog>()
    const loading = ref(false)
    const failed = ref(false)
    const retry = ref(0)
    const isNew = computed(() => !inbox.selectedThreadId)
    const provider = computed(() => isNew.value ? undefined : inbox.selectedThread?.modelProvider)
    const sessionId = computed(() => inbox.activeBackend === 'codex' ? undefined : inbox.selectedThreadId ?? undefined)
    const sessionModel = computed(() => sessionId.value ? inbox.selectedThread?.model : undefined)
    const canRead = computed(() => !sessionId.value || Boolean(inbox.selectedThread))
    const currentModel = computed(() => isNew.value ? catalog.value?.defaultModel : inbox.selectedThread?.model)
    const plannedModel = computed(() => inbox.draftGeneration.model ?? currentModel.value)
    const plannedOption = computed(() => catalog.value?.models.find((entry) => entry.model === plannedModel.value))
    const plannedEffort = computed(() => {
      if (inbox.draftGeneration.effort) return inbox.draftGeneration.effort
      if (plannedModel.value === currentModel.value) {
        const inherited = isNew.value ? catalog.value?.defaultReasoningEffort : inbox.selectedThread?.reasoningEffort
        if (inherited) return inherited
      }
      return plannedOption.value?.defaultReasoningEffort
    })
    const selectedOption = computed(() => {
      if (isNew.value && !inbox.draftGeneration.model) return defaultOption
      return plannedModel.value ? modelOption(plannedModel.value) : ''
    })
    const label = computed(() => {
      const model = plannedModel.value
      if (model) return plannedOption.value?.displayName || model
      return t(isNew.value ? 'defaultModel' : 'modelUnknown')
    })
    const effort = computed(() => plannedEffort.value ? effortLabel(plannedEffort.value) : '')
    const pickerLabel = computed(() => effort.value
      ? t('nextMessageModelWithEffort', { model: label.value, effort: effort.value })
      : t('nextMessageModel', { model: label.value }),
    )

    watch(() => inbox.navigation, () => { open.value = false }, { flush: 'sync' })

    watch([() => inbox.activeWorkspaceId, () => inbox.activeBackend, sessionId, provider, sessionModel, canRead, retry], async ([workspace, backend, threadId, modelProvider], [previousWorkspace, previousBackend, previousThread, previousProvider], onCleanup) => {
      if (workspace !== previousWorkspace || backend !== previousBackend || threadId !== previousThread || modelProvider !== previousProvider) {
        catalog.value = undefined
      }
      failed.value = false
      loading.value = Boolean(workspace && canRead.value)
      if (!loading.value) return
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      try {
        const result = await api.models({ workspaceId: workspace, backend }, modelProvider, controller.signal, threadId)
        if (!controller.signal.aborted) catalog.value = result
      } catch {
        if (!controller.signal.aborted) failed.value = true
      } finally {
        if (!controller.signal.aborted) loading.value = false
      }
    }, { immediate: true })

    function selectModel(value: unknown) {
      if (value === selectedOption.value) return
      if (isNew.value && value === defaultOption) {
        inbox.draftGeneration = {}
        return
      }
      const option = catalog.value?.models.find(({ model }) => modelOption(model) === value)
      if (!option) return
      const { model, defaultReasoningEffort } = option
      if (model === currentModel.value) {
        inbox.draftGeneration = isNew.value ? { model } : {}
      } else {
        inbox.draftGeneration = { model, effort: defaultReasoningEffort }
      }
    }

    function selectEffort(value: unknown) {
      if (typeof value === 'string' && plannedOption.value?.reasoningEfforts.includes(value)) {
        inbox.draftGeneration = { ...inbox.draftGeneration, effort: value }
      }
    }

    return () => (inbox.activeBackend === 'codex' || catalog.value?.models.length || failed.value) ? (
      <DropdownMenuRoot open={open.value} onUpdate:open={(value) => { open.value = value }}>
        <DropdownMenuTrigger asChild>
          <button
            class="composer-option-trigger min-w-[min(7rem,100%)] max-w-[min(18rem,100%)] compact:min-w-[min(7rem,70%)] compact:max-w-full compact:flex-[1_1_min(7rem,70%)]"
            type="button"
            aria-label={pickerLabel.value}
            title={pickerLabel.value}
            disabled={inbox.active || inbox.draftSending || inbox.loadingThreadHistory}
          >
            <span class="truncate">{label.value}</span>
            {effort.value && <span class="flex-none text-muted compact:hidden">· {effort.value}</span>}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent class="composer-option-menu" align="start" side="top" sideOffset={8}>
            <ScrollArea class="menu-scroll">
              {loading.value && <DropdownMenuItem class="composer-option-item" disabled>{t('loadingModels')}</DropdownMenuItem>}
              {failed.value && (
                <>
                  <DropdownMenuItem class="composer-option-item" disabled>{t('modelListUnavailable')}</DropdownMenuItem>
                  <DropdownMenuItem class="composer-option-item" onSelect={(event) => { event.preventDefault(); retry.value++ }}>
                    {t('retry')}
                  </DropdownMenuItem>
                </>
              )}
              {catalog.value && (
                <>
                  <DropdownMenuLabel class="composer-option-menu-label">{t('model')}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup aria-label={t('model')} modelValue={selectedOption.value} onUpdate:modelValue={selectModel}>
                    {isNew.value && (
                      <DropdownMenuRadioItem class="select-item" value={defaultOption} onSelect={(event) => event.preventDefault()}>
                        <DropdownMenuItemIndicator><Check size={14} aria-hidden="true" /></DropdownMenuItemIndicator>
                        {t('defaultModel')}
                      </DropdownMenuRadioItem>
                    )}
                    {catalog.value.models.map(({ model, displayName }) => (
                      <DropdownMenuRadioItem class="select-item" value={modelOption(model)} key={model} onSelect={(event) => event.preventDefault()}>
                        <DropdownMenuItemIndicator><Check size={14} aria-hidden="true" /></DropdownMenuItemIndicator>
                        {displayName || model}
                      </DropdownMenuRadioItem>
                    ))}
                    {!catalog.value.models.length && (
                      <DropdownMenuItem class="composer-option-item" disabled>{t('noModels')}</DropdownMenuItem>
                    )}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator class="h-px mt-1 mx-[0.35rem] mb-[0.1rem] bg-line" />
                  <DropdownMenuLabel class="composer-option-menu-label">{t('reasoningEffort')}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup aria-label={t('reasoningEffort')} modelValue={plannedEffort.value ?? ''} onUpdate:modelValue={selectEffort}>
                    {plannedOption.value?.reasoningEfforts.map((value) => (
                      <DropdownMenuRadioItem class="select-item" value={value} key={value}>
                        <DropdownMenuItemIndicator><Check size={14} aria-hidden="true" /></DropdownMenuItemIndicator>
                        {effortLabel(value)}
                      </DropdownMenuRadioItem>
                    ))}
                    {!plannedOption.value?.reasoningEfforts.length && (
                      <DropdownMenuItem class="composer-option-item" disabled>{t('noReasoningEfforts')}</DropdownMenuItem>
                    )}
                  </DropdownMenuRadioGroup>
                </>
              )}
            </ScrollArea>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenuRoot>
    ) : null
  },
})
