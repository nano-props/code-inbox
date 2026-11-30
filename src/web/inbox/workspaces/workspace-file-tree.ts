import { computed, onScopeDispose, reactive, ref, shallowReactive, watch } from 'vue'
import type { WorkspaceFile, WorkspaceFileList } from '#/shared/workspace-files.ts'
import { api } from '#/web/api-client.ts'
import { asError } from '#/web/i18n/index.ts'
import { readStoredObject, storageKeys, writeStorage } from '#/web/browser-storage.ts'

interface FileTreeView {
  expandedPaths: string[]
  selectedPath: string | null
  previewPath: string | null
  scrollTop: number
}

function restoreFileTreeView(key: string): FileTreeView {
  const saved = readStoredObject(key)
  const scrollTop = saved?.scrollTop
  return {
    expandedPaths: Array.isArray(saved?.expandedPaths)
      ? [...new Set(saved.expandedPaths.filter((value: unknown): value is string => typeof value === 'string' && value !== ''))]
      : [],
    selectedPath: typeof saved?.selectedPath === 'string' ? saved.selectedPath || null : null,
    previewPath: typeof saved?.previewPath === 'string' ? saved.previewPath || null : null,
    scrollTop: typeof scrollTop === 'number' && Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0,
  }
}

const emptyChildren: WorkspaceFile[] = []

export function useWorkspaceFileTree(workspaceId: string) {
  const key = storageKeys.workspaceFileTree(workspaceId)
  const saved = reactive(restoreFileTreeView(key))
  const expanded = computed(() => new Set(saved.expandedPaths))
  const directories = shallowReactive(new Map<string, WorkspaceFileList>())
  const readErrors = shallowReactive(new Map<string, Error>())
  const loading = reactive(new Set<string>())
  const pending = new Map<string, Promise<WorkspaceFileList | undefined>>()
  const lifetime = new AbortController()
  const refreshing = ref(false)
  let refreshJob: Promise<void> | undefined
  let refreshRequested = false
  const root = computed(() => directories.get(''))
  const status = computed(() => {
    let truncated = false
    let stale = false

    function visit(path: string) {
      const result = directories.get(path)
      if (result?.truncated) truncated = true
      if ((path || result) && readErrors.has(path)) stale = true
      for (const node of result?.nodes ?? []) {
        if (node.kind === 'directory' && expanded.value.has(node.path)) visit(node.path)
      }
    }

    visit('')
    return { stale, truncated }
  })

  watch(saved, () => writeStorage(key, JSON.stringify(saved)), { flush: 'sync' })
  onScopeDispose(() => lifetime.abort())

  function children(node: WorkspaceFile) {
    if (node.kind === 'directory') return directories.get(node.path)?.nodes ?? emptyChildren
  }

  function read(path: string) {
    const existing = pending.get(path)
    if (existing) return existing

    const signal = lifetime.signal
    loading.add(path)
    const job = api.workspaceFiles(workspaceId, path, signal).then((result) => {
      if (signal.aborted) return
      directories.set(path, result)
      readErrors.delete(path)
      if (!result.truncated && (saved.expandedPaths.length || saved.selectedPath || saved.previewPath)) {
        const byPath = new Map(result.nodes.map((node) => [node.path, node]))
        const prefix = path ? path + '/' : ''
        const valid = (candidate: string, kind?: 'file' | 'directory') => {
          if (!candidate.startsWith(prefix) || candidate === path) return true
          const child = prefix + candidate.slice(prefix.length).split('/')[0]
          const node = byPath.get(child)
          if (!node) return false
          if (child !== candidate) return node.kind === 'directory'
          return kind === 'file' ? node.kind !== 'directory' : !kind || node.kind === kind
        }
        if (saved.expandedPaths.some((candidate) => !valid(candidate, 'directory'))) {
          saved.expandedPaths = saved.expandedPaths.filter((candidate) => valid(candidate, 'directory'))
        }
        if (saved.selectedPath && !valid(saved.selectedPath)) saved.selectedPath = null
        if (saved.previewPath && !valid(saved.previewPath, 'file')) saved.previewPath = null
      }
      return result
    }).catch((cause) => {
      if (!signal.aborted) readErrors.set(path, asError(cause))
      return undefined
    }).finally(() => {
      pending.delete(path)
      loading.delete(path)
    })
    pending.set(path, job)
    return job
  }

  async function readExpanded(path = '') {
    const fresh = await read(path)
    if (lifetime.signal.aborted) return
    const result = fresh ?? directories.get(path)
    await Promise.all((result?.nodes ?? []).filter((node) =>
      node.kind === 'directory' && expanded.value.has(node.path),
    ).map((node) => readExpanded(node.path)))
  }

  function refresh() {
    refreshRequested = true
    if (refreshJob) return refreshJob

    refreshing.value = true
    refreshJob = (async () => {
      while (refreshRequested && !lifetime.signal.aborted) {
        refreshRequested = false
        // A read started before a file operation can only finish before the refresh.
        await Promise.all(pending.values())
        if (!lifetime.signal.aborted) await readExpanded()
      }
    })().finally(() => {
      refreshJob = undefined
      refreshing.value = false
    })
    return refreshJob
  }

  function updateExpanded(paths: string[]) {
    const opening = paths.find((path) => !expanded.value.has(path))
    saved.expandedPaths = paths
    if (opening) void readExpanded(opening)
  }

  async function refreshParent(file: string) {
    const path = file.substring(0, file.lastIndexOf('/'))
    await pending.get(path)
    if (!lifetime.signal.aborted) await read(path)
  }

  return { root, saved, loading, refreshing, readErrors, status, children, refresh, refreshParent, updateExpanded }
}
