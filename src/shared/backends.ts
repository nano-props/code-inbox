export const backendNames = {
  codex: 'Codex',
  opencode: 'OpenCode',
  devin: 'Devin',
} as const

export type BackendId = keyof typeof backendNames

export const backendIds = Object.keys(backendNames) as BackendId[]

export type BackendAvailability = Record<BackendId, boolean>

export interface ThreadScope {
  workspaceId: string
  backend: BackendId
}

export function isBackendId(value: unknown): value is BackendId {
  return typeof value === 'string' && Object.hasOwn(backendNames, value)
}
