import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'

export const palettes = [
  { id: 'macos', label: 'macOS' },
  { id: 'mono', label: 'Mono' },
  { id: 'github', label: 'GitHub' },
] as const
export const modes = [
  { id: 'auto', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
] as const

const appearanceKey = 'codex-inbox.appearance'
const paletteKey = 'codex-inbox.palette'
const sidebarKey = 'codex-inbox.sidebar'

export function preference(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Preferences still apply for this page when browser storage is unavailable.
  }
}

export const usePreferences = defineStore('preferences', () => {
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const mode = ref(modes.find((item) => item.id === preference(appearanceKey))?.id ?? 'auto')
  const palette = ref(palettes.find((item) => item.id === preference(paletteKey))?.id ?? 'macos')
  const sidebarCollapsed = ref(preference(sidebarKey) === 'collapsed')

  function applyTheme() {
    const root = document.documentElement
    root.dataset.theme = mode.value === 'auto' ? (systemDark.matches ? 'dark' : 'light') : mode.value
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

  return { mode, palette, sidebarCollapsed, setMode, setPalette }
})
