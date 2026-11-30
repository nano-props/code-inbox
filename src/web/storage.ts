export const approvalModePrefix = 'code-inbox.approval-mode.'

export const storageKeys = {
  appearance: 'code-inbox.appearance',
  palette: 'code-inbox.palette',
  sidebar: 'code-inbox.sidebar',
  sidebarWidth: 'code-inbox.sidebar-width',
  language: 'code-inbox.language',
  workspace: 'code-inbox.workspace',
  workspaceThread: (id: string) => 'code-inbox.workspace-thread.' + id,
  workspaceArchive: (id: string) => 'code-inbox.workspace-archive.' + id,
  approvalMode: (id: string) => approvalModePrefix + id,
  workspaceFiles: (id: string) => 'code-inbox.files.' + id,
} as const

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
