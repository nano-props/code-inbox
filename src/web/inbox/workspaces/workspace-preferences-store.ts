import { defineStore } from 'pinia'
import { shallowReactive } from 'vue'
import { isBackendId } from '#/shared/backends.ts'
import type { BackendId } from '#/shared/backends.ts'
import type { ApprovalMode } from '#/shared/threads.ts'
import { approvalModeWorkspaceId, readStorage, storageKeys, writeStorage } from '#/web/browser-storage.ts'

function decodeApprovalMode(saved: string | null): ApprovalMode {
  return saved === 'never' || saved === 'full-access' ? saved : 'on-request'
}

export const useWorkspacePreferences = defineStore('workspace-preferences', () => {
  const agents = shallowReactive(new Map<string, { backend: BackendId; saved: boolean }>())
  const approvalModes = shallowReactive(new Map<string, { mode: ApprovalMode; saved: string | null }>())

  function preferredBackend(id: string) {
    const local = agents.get(id)
    if (local && !local.saved) return local.backend
    const backend = readStorage(storageKeys.workspaceAgent(id))
    return isBackendId(backend) ? backend : undefined
  }

  function setPreferredBackend(id: string, backend: BackendId) {
    const saved = writeStorage(storageKeys.workspaceAgent(id), backend)
    agents.set(id, { backend, saved })
  }

  function approvalMode(id: string): ApprovalMode {
    return approvalModes.get(id)?.mode ?? 'on-request'
  }

  function setApprovalMode(id: string, mode: ApprovalMode) {
    const saved = mode === 'on-request' ? null : mode
    const written = writeStorage(storageKeys.approvalMode(id), saved)
    approvalModes.set(id, { mode, saved: written ? saved : approvalModes.get(id)?.saved ?? null })
    return written
  }

  function applyStoredApprovalMode(id: string, saved: string | null, onBlocked: (id: string) => void) {
    const current = approvalModes.get(id)
    if (current?.saved === saved) return current.mode
    const storedMode = decodeApprovalMode(saved)
    // A persisted choice can be restored on load. An open tab must opt into an elevation itself.
    const mode = current && storedMode === 'full-access' ? current.mode : storedMode
    approvalModes.set(id, { mode, saved })
    if (mode !== storedMode) onBlocked(id)
    return mode
  }

  function syncApprovalMode(id: string, onBlocked: (id: string) => void) {
    return applyStoredApprovalMode(id, readStorage(storageKeys.approvalMode(id), approvalModes.get(id)?.saved), onBlocked)
  }

  function syncApprovalStorage(event: StorageEvent, onBlocked: (id: string) => void) {
    if (event.storageArea !== localStorage) return
    if (event.key === null) {
      for (const id of approvalModes.keys()) applyStoredApprovalMode(id, null, onBlocked)
      return
    }
    const id = approvalModeWorkspaceId(event.key)
    if (id && approvalModes.has(id)) applyStoredApprovalMode(id, event.newValue, onBlocked)
  }

  function initializeApprovalMode(id: string) {
    if (approvalModes.has(id)) return
    const saved = readStorage(storageKeys.approvalMode(id))
    approvalModes.set(id, { mode: decodeApprovalMode(saved), saved })
  }

  function forget(id: string) {
    approvalModes.delete(id)
    agents.delete(id)
    writeStorage(storageKeys.approvalMode(id), null)
    writeStorage(storageKeys.workspaceAgent(id), null)
  }

  function reset() {
    approvalModes.clear()
    agents.clear()
  }

  return {
    agents, approvalModes, preferredBackend, setPreferredBackend, approvalMode, setApprovalMode,
    syncApprovalMode, syncApprovalStorage, initializeApprovalMode, forget, reset,
  }
})
