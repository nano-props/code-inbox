import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'
import { browserLocale, i18n, isLocale } from '#/web/i18n/index.ts'
import type { Locale } from '#/web/i18n/index.ts'
import { preference, remember, storageKeys } from '#/web/storage.ts'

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

export const usePreferences = defineStore('preferences', () => {
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const mode = ref(modes.find((item) => item.id === preference(storageKeys.appearance))?.id ?? 'auto')
  const palette = ref(palettes.find((item) => item.id === preference(storageKeys.palette))?.id ?? 'macos')
  const resolvedTheme = ref<'light' | 'dark'>('light')
  const sidebarCollapsed = ref(preference(storageKeys.sidebar) === 'collapsed')
  const savedSidebarWidth = Number(preference(storageKeys.sidebarWidth))
  const sidebarWidth = ref(Number.isFinite(savedSidebarWidth) && savedSidebarWidth > 0 ? savedSidebarWidth : null)
  const savedLanguage = preference(storageKeys.language)
  const language = ref<Locale | 'auto'>(isLocale(savedLanguage) ? savedLanguage : 'auto')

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
    remember(storageKeys.language, value)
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
  watch([mode, palette], () => {
    applyTheme()
    remember(storageKeys.appearance, mode.value)
    remember(storageKeys.palette, palette.value)
  })
  watch(sidebarCollapsed, (collapsed) => remember(storageKeys.sidebar, collapsed ? 'collapsed' : 'expanded'))
  watch(sidebarWidth, (width) => remember(storageKeys.sidebarWidth, width === null ? null : String(width)))

  return { mode, palette, language, resolvedTheme, sidebarCollapsed, sidebarWidth, setMode, setPalette, setLanguage }
})
