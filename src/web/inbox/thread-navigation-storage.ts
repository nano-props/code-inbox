import type { BackendId } from '#/shared/backends.ts'
import type { ThreadList, InboxView } from '#/web/inbox/inbox-routes.ts'
import { readStoredObject, storageKeys, writeStorage } from '#/web/browser-storage.ts'

interface ThreadNavigation {
  list: ThreadList
  activeThreadId: string | null
  archivedThreadId: string | null
}

function readThreadNavigation(workspaceId: string, backend: BackendId): ThreadNavigation {
  const saved = readStoredObject(storageKeys.threadNavigation(workspaceId, backend))
  return {
    list: saved?.list === 'archived' ? 'archived' : 'active',
    activeThreadId: typeof saved?.activeThreadId === 'string' && saved.activeThreadId
      ? saved.activeThreadId : null,
    archivedThreadId: typeof saved?.archivedThreadId === 'string' && saved.archivedThreadId
      ? saved.archivedThreadId : null,
  }
}

function writeThreadNavigation(workspaceId: string, backend: BackendId, state: ThreadNavigation) {
  writeStorage(storageKeys.threadNavigation(workspaceId, backend), JSON.stringify(state))
}

export function storedThreadView(workspaceId: string, backend: BackendId): InboxView {
  if (!workspaceId) return 'active'
  const state = readThreadNavigation(workspaceId, backend)
  const threadId = state.list === 'archived' ? state.archivedThreadId : state.activeThreadId
  return threadId ? { threadId, list: state.list } : state.list
}

export function storeThreadList(workspaceId: string, backend: BackendId, list: ThreadList, threadId: string | null) {
  const state = readThreadNavigation(workspaceId, backend)
  const archivedThreadId = list === 'archived' && threadId ? state.archivedThreadId : null
  if (state.list === list && state.archivedThreadId === archivedThreadId) return
  writeThreadNavigation(workspaceId, backend, { ...state, list, archivedThreadId })
}

export function storeSelectedThread(workspaceId: string, backend: BackendId, list: ThreadList, threadId: string) {
  const state = readThreadNavigation(workspaceId, backend)
  const key = list === 'archived' ? 'archivedThreadId' : 'activeThreadId'
  if (state[key] !== threadId) writeThreadNavigation(workspaceId, backend, { ...state, [key]: threadId })
}

export function forgetStoredThread(workspaceId: string, backend: BackendId, threadId: string, list: ThreadList): boolean {
  const state = readThreadNavigation(workspaceId, backend)
  const key = list === 'archived' ? 'archivedThreadId' : 'activeThreadId'
  if (state[key] !== threadId) return false
  writeThreadNavigation(workspaceId, backend, { ...state, [key]: null })
  return true
}
