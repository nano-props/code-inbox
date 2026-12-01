import type { BackendId } from '#/shared/backends.ts'

const workspacePrefix = 'code-inbox.workspace.'
const approvalModeSuffix = '.approval-mode'

export const storageKeys = {
  preferences: 'code-inbox.preferences',
  activeWorkspace: 'code-inbox.active-workspace',
  fileDialogWorkspace: 'code-inbox.file-dialog-workspace',
  workspaceAgent: (id: string) => workspacePrefix + id + '.active-agent',
  threadNavigation: (id: string, backend: BackendId) => workspacePrefix + id + '.' + backend + '.thread-navigation',
  workspaceFileTree: (id: string) => workspacePrefix + id + '.file-tree',
  approvalMode: (id: string) => workspacePrefix + id + approvalModeSuffix,
} as const

export function approvalModeWorkspaceId(key: string): string | undefined {
  if (key.startsWith(workspacePrefix) && key.endsWith(approvalModeSuffix)) {
    return key.slice(workspacePrefix.length, -approvalModeSuffix.length) || undefined
  }
}

export function readStorage(key: string, unavailable: string | null = null): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return unavailable
  }
}

export function writeStorage(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function readStoredObject(key: string): Record<string, unknown> | undefined {
  const raw = readStorage(key)
  if (raw === null) return
  try {
    const value: unknown = JSON.parse(raw)
    if (isStoredObject(value)) return value
  } catch {
    // Ignore a malformed browser preference.
  }
}

function isStoredObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
