import type { InboxList, InboxView } from '#/web/inbox-routes.ts'
import { readStoredObject, storageKeys, writeStorage } from '#/web/storage.ts'

interface WorkspaceNavigation {
  list: InboxList
  workspaceThreadId: string | null
  archiveThreadId: string | null
}

function readWorkspaceNavigation(workspaceId: string): WorkspaceNavigation {
  const saved = readStoredObject(storageKeys.workspaceNavigation(workspaceId))
  return {
    list: saved?.list === 'archive' ? 'archive' : 'workspace',
    workspaceThreadId: typeof saved?.workspaceThreadId === 'string' && saved.workspaceThreadId
      ? saved.workspaceThreadId : null,
    archiveThreadId: typeof saved?.archiveThreadId === 'string' && saved.archiveThreadId
      ? saved.archiveThreadId : null,
  }
}

function writeWorkspaceNavigation(workspaceId: string, state: WorkspaceNavigation) {
  writeStorage(storageKeys.workspaceNavigation(workspaceId), JSON.stringify(state))
}

export function storedWorkspaceView(workspaceId: string): InboxView {
  if (!workspaceId) return 'workspace'
  const state = readWorkspaceNavigation(workspaceId)
  const threadId = state.list === 'archive' ? state.archiveThreadId : state.workspaceThreadId
  return threadId ? { threadId, list: state.list } : state.list
}

export function storeWorkspaceList(workspaceId: string, list: InboxList, threadId: string | null) {
  const state = readWorkspaceNavigation(workspaceId)
  const archiveThreadId = list === 'archive' && threadId ? state.archiveThreadId : null
  if (state.list === list && state.archiveThreadId === archiveThreadId) return
  writeWorkspaceNavigation(workspaceId, { ...state, list, archiveThreadId })
}

export function storeWorkspaceThread(workspaceId: string, list: InboxList, threadId: string) {
  const state = readWorkspaceNavigation(workspaceId)
  const key = list === 'archive' ? 'archiveThreadId' : 'workspaceThreadId'
  if (state[key] !== threadId) writeWorkspaceNavigation(workspaceId, { ...state, [key]: threadId })
}

export function forgetWorkspaceThread(workspaceId: string, threadId: string, list: InboxList): boolean {
  const state = readWorkspaceNavigation(workspaceId)
  const key = list === 'archive' ? 'archiveThreadId' : 'workspaceThreadId'
  if (state[key] !== threadId) return false
  writeWorkspaceNavigation(workspaceId, { ...state, [key]: null })
  return true
}
