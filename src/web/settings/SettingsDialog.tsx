import { displayError, languages, t } from '#/web/i18n/index.ts'
import { defineComponent, onScopeDispose, ref, watch } from 'vue'
import { LogOut, Settings, X } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from 'reka-ui'
import { formatBuildInfo } from '#/shared/build-info.ts'
import { api } from '#/web/api-client.ts'
import { useSession } from '#/web/sessions/session-store.ts'
import { modes, palettes, usePreferences } from '#/web/settings/preferences-store.ts'
import { SelectField } from '#/web/components/SelectField.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

export const SettingsDialog = defineComponent({
  setup() {
    const session = useSession()
    const preferences = usePreferences()
    const open = ref(false)
    const version = ref<string | null>()
    const loadingVersion = ref(false)
    const versionScope = new AbortController()

    onScopeDispose(() => versionScope.abort())

    async function loadVersion() {
      if (loadingVersion.value || session.phase !== 'ready') return
      loadingVersion.value = true
      try {
        const signal = AbortSignal.any([versionScope.signal, AbortSignal.timeout(3_000)])
        const build = await api.version(signal)
        if (!versionScope.signal.aborted) version.value = formatBuildInfo(build)
      } catch {
        if (!versionScope.signal.aborted) version.value = null
      } finally {
        loadingVersion.value = false
      }
    }

    watch(() => session.phase, (phase) => {
      if (phase === 'ready' && version.value === undefined) void loadVersion()
    }, { immediate: true })

    return () => (
      <DialogRoot open={open.value} onUpdate:open={(value) => { open.value = value }}>
        <DialogTrigger asChild>
          <button class="icon-button" type="button" title={t('settings')} aria-label={t('settings')}>
            <Settings size={16} />
          </button>
        </DialogTrigger>
        <DialogPortal>
          <DialogOverlay class="settings-overlay" />
          <DialogContent class="settings">
            <header class="settings-heading">
              <DialogTitle>{t('settings')}</DialogTitle>
              <DialogClose class="icon-button" aria-label={t('closeSettings')}>
                <X size={17} />
              </DialogClose>
            </header>
            <DialogDescription class="sr-only">{t('settingsDescription')}</DialogDescription>
            <ScrollArea class="dialog-scroll" contentClass="py-[0.55rem] px-[0.8rem]">
              <SelectField
                id="settings-palette"
                label={t('themePreset')}
                value={preferences.palette}
                options={palettes.map((option) => (option.id === 'mono' ? { ...option, label: t('mono') } : option))}
                onChange={preferences.setPalette}
              />
              <SelectField
                id="settings-appearance"
                label={t('appearance')}
                value={preferences.mode}
                options={modes.map((option) => ({ ...option, label: t(option.label) }))}
                onChange={preferences.setMode}
              />
              <SelectField
                id="settings-language"
                label={t('language')}
                value={preferences.language}
                options={[{ id: 'auto', label: t('system') }, ...languages]}
                onChange={preferences.setLanguage}
              />
              <div class="settings-row">
                <span>{t('version')}</span>
                <div class="flex items-center gap-2 text-end">
                  <span class="text-muted" role="status">
                    {version.value === null
                      ? loadingVersion.value ? t('loading') : t('versionUnavailable')
                      : version.value && <code>{version.value}</code>}
                  </span>
                  {version.value === null && (
                    <button
                      class="quiet-button shrink-0"
                      type="button"
                      aria-disabled={loadingVersion.value}
                      onClick={() => { if (open.value) void loadVersion() }}
                    >
                      {t('retry')}
                    </button>
                  )}
                </div>
              </div>
              {session.phase === 'ready' && (
                <div class="settings-row flex-col items-stretch justify-center">
                  <button class="quiet-button" type="button" disabled={session.busy} onClick={() => void session.signOut()}>
                    <LogOut size={16} aria-hidden="true" />
                    {t('signOut')}
                  </button>
                  {session.error && <p class="pt-0 px-[0.55rem] pb-[0.35rem] text-danger-text text-inbox-sm wrap-anywhere" role="alert">{displayError(session.error)}</p>}
                </div>
              )}
            </ScrollArea>
          </DialogContent>
        </DialogPortal>
      </DialogRoot>
    )
  },
})
