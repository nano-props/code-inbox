import { computed, onScopeDispose, reactive, ref, shallowReactive, watch } from 'vue'
import type { WorkspaceFile, WorkspaceFileList } from '#/shared/workspace-files.ts'
import { api } from '#/web/api.ts'
import { asError } from '#/web/i18n/index.ts'
import { preference, remember, storageKeys } from '#/web/storage.ts'

interface FileTreePreference {
  expanded: string[]
  selected: string
  scrollTop: number
}

function restorePreference(key: string): FileTreePreference {
  try {
    const saved = JSON.parse(preference(key) ?? 'null')
    return {
      expanded: Array.isArray(saved?.expanded) ? saved.expanded.filter((value: unknown) => typeof value === 'string') : [],
      selected: typeof saved?.selected === 'string' ? saved.selected : '',
      scrollTop: Number.isFinite(saved?.scrollTop) ? Math.max(0, saved.scrollTop) : 0,
    }
  } catch {
    return { expanded: [], selected: '', scrollTop: 0 }
  }
}

const emptyChildren: WorkspaceFile[] = []

export function useWorkspaceFileTree(workspaceId: string) {
  const key = storageKeys.workspaceFiles(workspaceId)
  const saved = reactive(restorePreference(key))
  const expanded = computed(() => new Set(saved.expanded))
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

  watch(saved, () => remember(key, JSON.stringify(saved)))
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
      if (!result.truncated && (saved.expanded.length || saved.selected)) {
        const directChildren = new Set(result.nodes.map((node) => node.path))
        const valid = (candidate: string) => {
          const prefix = path && path + '/'
          if (prefix && !candidate.startsWith(prefix)) return true
          const child = prefix + candidate.slice(prefix.length).split('/')[0]
          return !child || directChildren.has(child)
        }
        if (saved.expanded.some((candidate) => !valid(candidate))) saved.expanded = saved.expanded.filter(valid)
        if (!valid(saved.selected)) saved.selected = ''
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
    saved.expanded = paths
    if (opening) void readExpanded(opening)
  }

  async function refreshParent(file: string) {
    const path = file.substring(0, file.lastIndexOf('/'))
    await pending.get(path)
    if (!lifetime.signal.aborted) await read(path)
  }

  return { root, saved, loading, refreshing, readErrors, status, children, refresh, refreshParent, updateExpanded }
}
