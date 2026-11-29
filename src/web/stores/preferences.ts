import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'
import { browserLocale, i18n, isLocale } from '#/web/i18n/index.ts'
import type { Locale } from '#/web/i18n/index.ts'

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

const appearanceKey = 'code-inbox.appearance'
const paletteKey = 'code-inbox.palette'
const sidebarKey = 'code-inbox.sidebar'
const sidebarWidthKey = 'code-inbox.sidebar-width'
const languageKey = 'code-inbox.language'

export function preference(key: string, fallback: string | null = null) {
  try {
    return localStorage.getItem(key)
  } catch {
    return fallback
  }
}

export function remember(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export const usePreferences = defineStore('preferences', () => {
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const mode = ref(modes.find((item) => item.id === preference(appearanceKey))?.id ?? 'auto')
  const palette = ref(palettes.find((item) => item.id === preference(paletteKey))?.id ?? 'macos')
  const resolvedTheme = ref<'light' | 'dark'>('light')
  const sidebarCollapsed = ref(preference(sidebarKey) === 'collapsed')
  const savedSidebarWidth = Number(preference(sidebarWidthKey))
  const sidebarWidth = ref(Number.isFinite(savedSidebarWidth) && savedSidebarWidth > 0 ? savedSidebarWidth : null)
  const savedLanguage = preference(languageKey)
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
    remember(languageKey, value)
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
    remember(appearanceKey, mode.value)
    remember(paletteKey, palette.value)
  })
  watch(sidebarCollapsed, (collapsed) => remember(sidebarKey, collapsed ? 'collapsed' : 'expanded'))
  watch(sidebarWidth, (width) => remember(sidebarWidthKey, width === null ? null : String(width)))

  return { mode, palette, language, resolvedTheme, sidebarCollapsed, sidebarWidth, setMode, setPalette, setLanguage }
})
