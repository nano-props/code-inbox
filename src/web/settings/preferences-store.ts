import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'
import { browserLocale, i18n, isLocale } from '#/web/i18n/index.ts'
import type { Locale } from '#/web/i18n/index.ts'
import { readStoredObject, storageKeys, writeStorage } from '#/web/browser-storage.ts'

export const palettes = [
  { id: 'macos', label: 'macOS' },
  { id: 'mono', label: 'Mono' },
  { id: 'github', label: 'GitHub' },
] as const
export const modes = [
  { id: 'auto', label: 'system' },
  { id: 'light', label: 'light' },
  { id: 'dark', label: 'dark' },
] as const

interface BrowserPreferences {
  themeMode: (typeof modes)[number]['id']
  palette: (typeof palettes)[number]['id']
  language: Locale | 'auto'
  sidebarCollapsed: boolean
  sidebarWidth: number | null
  showActiveWorkspaceOnly: boolean
}

function readPreferences(): BrowserPreferences {
  const saved = readStoredObject(storageKeys.preferences)
  const width = saved?.sidebarWidth
  return {
    themeMode: modes.find((item) => item.id === saved?.themeMode)?.id ?? 'auto',
    palette: palettes.find((item) => item.id === saved?.palette)?.id ?? 'macos',
    language: isLocale(saved?.language) ? saved.language : 'auto',
    sidebarCollapsed: saved?.sidebarCollapsed === true,
    sidebarWidth: typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : null,
    showActiveWorkspaceOnly: saved?.showActiveWorkspaceOnly === true,
  }
}

function savePreferences(changes: Partial<BrowserPreferences>) {
  writeStorage(storageKeys.preferences, JSON.stringify({ ...readPreferences(), ...changes }))
}

export const usePreferences = defineStore('preferences', () => {
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const saved = readPreferences()
  const mode = ref(saved.themeMode)
  const palette = ref(saved.palette)
  const language = ref(saved.language)
  const resolvedTheme = ref<'light' | 'dark'>('light')
  const sidebarCollapsed = ref(saved.sidebarCollapsed)
  const sidebarWidth = ref(saved.sidebarWidth)
  const showActiveWorkspaceOnly = ref(saved.showActiveWorkspaceOnly)

  function applyLanguage() {
    const preferred = navigator.languages.length ? navigator.languages : [navigator.language]
    const locale = language.value === 'auto' ? browserLocale(preferred) : language.value
    i18n.global.locale.value = locale
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : locale
  }

  function setLanguage(value: unknown) {
    if (value === 'auto' || isLocale(value)) language.value = value
  }

  applyLanguage()
  window.addEventListener('languagechange', applyLanguage)
  onScopeDispose(() => window.removeEventListener('languagechange', applyLanguage))
  watch(language, (value) => {
    applyLanguage()
    savePreferences({ language: value })
  })

  function applyTheme() {
    const root = document.documentElement
    resolvedTheme.value = mode.value === 'auto' ? (systemDark.matches ? 'dark' : 'light') : mode.value
    root.dataset.theme = resolvedTheme.value
    root.dataset.colorTheme = palette.value
  }

  function setPalette(value: unknown) {
    const choice = palettes.find((item) => item.id === value)
    if (choice) palette.value = choice.id
  }

  function setMode(value: unknown) {
    const choice = modes.find((item) => item.id === value)
    if (choice) mode.value = choice.id
  }

  applyTheme()
  systemDark.addEventListener('change', applyTheme)
  onScopeDispose(() => systemDark.removeEventListener('change', applyTheme))
  watch([mode, palette], ([themeMode, nextPalette], [previousMode, previousPalette]) => {
    applyTheme()
    savePreferences({
      ...(themeMode === previousMode ? {} : { themeMode }),
      ...(nextPalette === previousPalette ? {} : { palette: nextPalette }),
    })
  })
  watch(sidebarCollapsed, (value) => savePreferences({ sidebarCollapsed: value }))
  watch(sidebarWidth, (value) => savePreferences({ sidebarWidth: value }))
  watch(showActiveWorkspaceOnly, (value) => savePreferences({ showActiveWorkspaceOnly: value }))

  return { mode, palette, language, resolvedTheme, sidebarCollapsed, sidebarWidth, showActiveWorkspaceOnly, setMode, setPalette, setLanguage }
})
