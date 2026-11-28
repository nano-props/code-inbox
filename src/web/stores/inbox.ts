import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import type { RouteLocationNormalizedLoaded, RouteLocationRaw, Router } from 'vue-router'
import type { LiveThread, Thread, ThreadAction, Turn, Workspace, WorkspaceCatalog } from '../../shared/chat.ts'
import { attachmentLimitError, attachmentName } from '../../shared/attachments.ts'
import { AppError } from '../../shared/errors.ts'
import { api } from '../api.ts'
import { asError, t } from '../i18n/index.ts'
import { preference, remember } from './preferences.ts'

export const titleFor = (thread: Thread) => thread.name || thread.preview || t('newConversation')
const workspaceKey = 'codex-inbox.workspace'

function inboxLocation(
  workspaceId: string,
  threadId: string | null,
  query: RouteLocationNormalizedLoaded['query'],
): RouteLocationRaw {
  if (!workspaceId) return { name: 'home', query }
  return threadId
    ? { name: 'conversation', params: { workspaceId, threadId }, query }
    : { name: 'workspace', params: { workspaceId }, query }
}

const byId = <T extends { id: string }>(entries: T[]) => [
  ...new Map(entries.map((entry) => [entry.id, entry])).values(),
]

export const useInbox = defineStore('inbox', () => {
  const workspaces = ref<Workspace[]>([])
  const activeWorkspaceId = ref('')
  let currentCatalog: WorkspaceCatalog | undefined
  const workspace = computed(() => workspaces.value.find((entry) => entry.id === activeWorkspaceId.value)?.path || '')
  let router: Router | undefined
  let stopRoute: (() => void) | undefined
  const threads = ref<Thread[]>([])
  const showArchived = ref(false)
  const threadCursor = ref<string | null>(null)
  const selectedId = ref<string | null>(null)
  const selected = ref<Thread>()
  const turns = ref<Turn[]>([])
  const turnCursor = ref<string | null>(null)
  const live = ref<LiveThread>({ approvals: [], revision: 0 })
  const draft = ref('')
  const draftFiles = shallowRef<File[]>([])
  const pending = ref<{ version: number; text: string; attachments: string[]; previousTurnId?: string }>()
  const navigation = ref(0)
  const pendingMessage = computed(() => pending.value?.version === navigation.value ? pending.value : undefined)
  const connection = ref<'connecting' | 'online' | 'offline'>('connecting')
  const error = ref<Error | null>(null)
  const sending = ref(false)
  const loading = ref(false)
  const loadingOlder = ref(false)
  let events: EventSource | undefined
  let listTimer: ReturnType<typeof setTimeout> | undefined
  let pageCount = 1
  let listRequest = 0
  let lifecycle = 0

  const active = computed(() => live.value.turn?.status === 'inProgress')
  const canSend = computed(() => Boolean(activeWorkspaceId.value && !showArchived.value && !sending.value
    && !active.value && !loading.value && (draft.value.trim() || draftFiles.value.length)))
  const allTurns = computed(() => byId([...turns.value, ...(live.value.turn ? [live.value.turn] : [])]))
  const messages = computed(() => allTurns.value.flatMap((turn) => turn.messages).filter((message) => message.text || message.attachments?.length))
  const threadTitle = computed(() => (
    selected.value ? titleFor(selected.value) : t(showArchived.value ? 'archivedConversations' : 'newConversation')
  ))

  function acceptLive(state: LiveThread) {
    if (state.revision >= live.value.revision) live.value = state
  }

  async function refreshList() {
    const workspaceId = activeWorkspaceId.value
    if (!workspaceId) return
    const request = ++listRequest
    const archived = showArchived.value
    let cursor: string | null = null
    const entries: Thread[] = []
    for (let page = 0; page < pageCount; page++) {
      const result = await api.threads(workspaceId, cursor ?? undefined, archived)
      if (request !== listRequest) return
      entries.push(...result.data)
      cursor = result.nextCursor
      if (!cursor) break
    }
    threads.value = byId(entries)
    threadCursor.value = cursor
  }

  function syncList() {
    clearTimeout(listTimer)
    listTimer = setTimeout(() => void refreshList().catch((cause) => (error.value = asError(cause))), 350)
  }

  async function openThread(id: string | null) {
    const version = ++navigation.value
    selectedId.value = id
    selected.value = threads.value.find((thread) => thread.id === id)
    live.value = { approvals: [], revision: 0 }
    turns.value = []
    turnCursor.value = null
    draft.value = ''
    draftFiles.value = []
    error.value = null
    loading.value = Boolean(id)
    loadingOlder.value = false
    if (!id) return
    try {
      const history = await api.history(activeWorkspaceId.value, id)
      if (version !== navigation.value) return
      if (history.archived !== showArchived.value) {
        goTo(activeWorkspaceId.value, id, true, history.archived)
        return
      }
      selected.value = history.thread
      turns.value = history.turns.reverse()
      turnCursor.value = history.nextCursor
      acceptLive(history.live)
    } catch (cause) {
      if (version === navigation.value) error.value = asError(cause)
    } finally {
      if (version === navigation.value) loading.value = false
    }
  }

  function goTo(workspaceId: string, threadId: string | null, replace = false, archived = showArchived.value) {
    if (!router) return
    const query = { ...router.currentRoute.value.query }
    if (workspaceId && archived) query.archived = '1'
    else delete query.archived
    const destination = inboxLocation(workspaceId, threadId, query)
    const run = lifecycle
    const result = replace ? router.replace(destination) : router.push(destination)
    void result.catch((cause) => {
      if (run === lifecycle) error.value = asError(cause)
    })
  }

  function navigate(id: string | null) {
    if (!activeWorkspaceId.value) return
    if (id === null && !showArchived.value && selectedId.value === null) void openThread(null)
    else goTo(activeWorkspaceId.value, id, false, id !== null && showArchived.value)
  }

  function setArchiveView(archived: boolean) {
    if (activeWorkspaceId.value) goTo(activeWorkspaceId.value, null, false, archived)
  }

  function applyRoute(route: RouteLocationNormalizedLoaded) {
    if (!currentCatalog) return
    const { defaultId } = currentCatalog
    const legacy = route.name === 'home' ? new URLSearchParams(route.hash.slice(1)) : null
    const requested = typeof route.params.workspaceId === 'string' ? route.params.workspaceId : legacy?.get('workspace')
    const thread = typeof route.params.threadId === 'string' ? route.params.threadId : legacy?.get('thread') || null
    const saved = preference(workspaceKey)
    const workspace = workspaces.value.find(
      (entry) => entry.id === (requested || (thread ? defaultId : saved)),
    )
    const workspaceId = workspace?.id ?? defaultId
    if (!workspaceId) {
      showArchived.value = false
      if (activeWorkspaceId.value) activateWorkspace('', null)
      if (route.name !== 'home' || route.hash || route.query.archived) goTo('', null, true)
      return
    }
    const archived = route.query.archived === '1'
    const selectedThread = !requested || workspace ? thread : null
    if (route.name === 'home' || !workspace) {
      goTo(workspaceId, selectedThread, true, archived)
      return
    }
    const archiveViewChanged = archived !== showArchived.value
    showArchived.value = archived
    if (workspaceId !== activeWorkspaceId.value) activateWorkspace(workspaceId, selectedThread)
    else {
      if (archiveViewChanged) resetList()
      if (archiveViewChanged || selectedThread !== selectedId.value) void openThread(selectedThread)
    }
  }

  function resetList() {
    const id = activeWorkspaceId.value
    ++listRequest
    pageCount = 1
    clearTimeout(listTimer)
    threads.value = []
    threadCursor.value = null
    void refreshList().catch((cause) => {
      if (activeWorkspaceId.value === id) error.value = asError(cause)
    })
  }

  function activateWorkspace(id: string, thread: string | null) {
    activeWorkspaceId.value = id
    remember(workspaceKey, id)
    void openThread(thread)
    resetList()
    connect(id)
  }

  function switchWorkspace(id: string) {
    if (id === activeWorkspaceId.value || !workspaces.value.some((entry) => entry.id === id)) return
    goTo(id, null, false, false)
  }

  async function addWorkspace(path: string) {
    const run = lifecycle
    const catalog = await api.addWorkspace(path)
    if (run !== lifecycle) return
    updateCatalog(catalog)
    switchWorkspace(catalog.id)
  }

  function updateCatalog(catalog: WorkspaceCatalog) {
    workspaces.value = catalog.workspaces
    currentCatalog = catalog
  }

  async function closeWorkspace(id: string) {
    const run = lifecycle
    const catalog = await api.closeWorkspace(id)
    if (run !== lifecycle) return
    const previous = workspaces.value
    const routeId = router?.currentRoute.value.params.workspaceId
    const selected = typeof routeId === 'string' ? routeId : activeWorkspaceId.value
    updateCatalog(catalog)
    const remaining = new Set(workspaces.value.map((workspace) => workspace.id))
    if (!selected || remaining.has(selected)) return
    const index = previous.findIndex((workspace) => workspace.id === selected)
    const next = previous.slice(index + 1).find((workspace) => remaining.has(workspace.id))
      ?? previous.slice(0, index).reverse().find((workspace) => remaining.has(workspace.id))
    goTo(next?.id ?? catalog.defaultId ?? '', null, true)
  }

  async function loadEarlier() {
    const id = selectedId.value
    const cursor = turnCursor.value
    if (!id || !cursor || loadingOlder.value) return
    const version = navigation.value
    loadingOlder.value = true
    try {
      const earlier = await api.history(activeWorkspaceId.value, id, cursor)
      if (version !== navigation.value) return
      turns.value = byId([...earlier.turns.reverse(), ...turns.value])
      turnCursor.value = earlier.nextCursor
    } catch (cause) {
      if (version === navigation.value) error.value = asError(cause)
    } finally {
      if (version === navigation.value) loadingOlder.value = false
    }
  }

  function attachFiles(files: readonly File[]) {
    if (!files.length || !activeWorkspaceId.value || showArchived.value || sending.value) return
    const next = [...draftFiles.value, ...files]
    const limit = attachmentLimitError(next)
    if (limit) {
      error.value = new AppError(limit)
      return
    }
    draftFiles.value = next
    error.value = null
  }

  function removeAttachment(index: number) {
    draftFiles.value = draftFiles.value.filter((_, position) => position !== index)
  }

  async function send() {
    if (!canSend.value) return
    const text = draft.value.trim()
    const files = draftFiles.value
    const id = selectedId.value
    const workspaceId = activeWorkspaceId.value
    const version = navigation.value
    const run = lifecycle
    sending.value = true
    pending.value = { version, text, attachments: files.map((file) => attachmentName(file.name)), previousTurnId: live.value.turn?.id }
    draft.value = ''
    draftFiles.value = []
    error.value = null
    try {
      const result = await api.send(workspaceId, text, id ?? undefined, files)
      if (run !== lifecycle) return
      if (
        !id &&
        workspaceId === activeWorkspaceId.value &&
        !threads.value.some((thread) => thread.id === result.thread.id)
      ) {
        threads.value = [result.thread, ...threads.value]
      }
      if (version === navigation.value) {
        if (!id) {
          selectedId.value = result.thread.id
          selected.value = result.thread
          goTo(workspaceId, result.thread.id, true)
        }
        acceptLive(result.live)
        // A later reply may finish between the POST response and the stream reconnect.
        void refreshCurrent(result.thread.id, version).catch((cause) => {
          if (version === navigation.value) error.value = asError(cause)
        })
      }
      if (workspaceId === activeWorkspaceId.value) syncList()
    } catch (cause) {
      if (version === navigation.value) {
        if (!draft.value) draft.value = text
        draftFiles.value = files
        error.value = asError(cause)
      }
    } finally {
      if (run === lifecycle) {
        sending.value = false
        pending.value = undefined
      }
    }
  }

  async function refreshCurrent(id: string, version = navigation.value) {
    const result = await api.history(activeWorkspaceId.value, id)
    if (version !== navigation.value || id !== selectedId.value) return
    if (result.archived !== showArchived.value) {
      goTo(activeWorkspaceId.value, id, true, result.archived)
      return
    }
    selected.value = result.thread
    turns.value = byId([...turns.value, ...result.turns.reverse()])
    // Keep the earlier cursor when the user has already paged back.
    if (!turnCursor.value && turns.value.length <= result.turns.length) turnCursor.value = result.nextCursor
    acceptLive(result.live)
  }

  function connect(workspaceId: string) {
    events?.close()
    events = undefined
    connection.value = 'connecting'
    if (!workspaceId) return
    let initialConnection = true
    const stream = api.events(workspaceId)
    events = stream
    stream.onopen = () => {
      if (stream !== events) return
      connection.value = 'online'
      if (initialConnection) {
        initialConnection = false
      } else {
        live.value = { ...live.value, revision: 0 }
        void refreshList().catch((cause) => (error.value = asError(cause)))
        const id = selectedId.value
        if (id) void refreshCurrent(id).catch((cause) => (error.value = asError(cause)))
      }
    }
    stream.onerror = () => {
      if (stream !== events) return
      connection.value = 'offline'
      const previousCatalog = currentCatalog
      void api.workspaces().then(
        (catalog) => {
          if (stream !== events || currentCatalog !== previousCatalog) return
          if (catalog.workspaces.some((workspace) => workspace.id === workspaceId)) return
          updateCatalog(catalog)
          if (router) applyRoute(router.currentRoute.value)
        },
        () => {},
      )
    }
    stream.onmessage = (event) => {
      if (stream !== events) return
      const payload: { threadId: string; live: LiveThread } = JSON.parse(event.data)
      if (payload.threadId === selectedId.value) {
        const previous = live.value.turn
        if (previous && previous.id !== payload.live.turn?.id) turns.value = byId([...turns.value, previous])
        acceptLive(payload.live)
      }
      if (payload.live.turn?.status !== 'inProgress') syncList()
    }
    stream.addEventListener('threadChanged', (event: MessageEvent<string>) => {
      if (stream !== events) return
      const { threadId, action }: { threadId: string; action: ThreadAction } = JSON.parse(event.data)
      applyThreadChange(threadId, action)
    })
  }

  function applyThreadChange(id: string, action: ThreadAction) {
    const movesOutOfView = action === (showArchived.value ? 'unarchive' : 'archive')
    if (action === 'delete' || movesOutOfView) {
      ++listRequest
      threads.value = threads.value.filter((thread) => thread.id !== id)
      if (router?.currentRoute.value.params.threadId === id) goTo(activeWorkspaceId.value, null, true)
    }
    syncList()
  }

  async function changeThread(id: string, action: ThreadAction) {
    const workspaceId = activeWorkspaceId.value
    const run = lifecycle
    await api.changeThread(workspaceId, id, action)
    if (run === lifecycle && activeWorkspaceId.value === workspaceId) applyThreadChange(id, action)
  }

  async function act(action: () => Promise<unknown>) {
    error.value = null
    try {
      await action()
    } catch (cause) {
      error.value = asError(cause)
    }
  }

  async function start(appRouter: Router) {
    const run = ++lifecycle
    const previousCatalog = currentCatalog
    router = appRouter
    stopRoute = watch(appRouter.currentRoute, applyRoute)
    try {
      const catalog = await api.workspaces()
      if (run !== lifecycle || currentCatalog !== previousCatalog) return
      updateCatalog(catalog)
      applyRoute(appRouter.currentRoute.value)
    } catch (cause) {
      if (run === lifecycle && currentCatalog === previousCatalog) error.value = asError(cause)
    }
  }

  function stop() {
    ++lifecycle
    ++listRequest
    ++navigation.value
    events?.close()
    events = undefined
    clearTimeout(listTimer)
    stopRoute?.()
    stopRoute = undefined
    router = undefined
    activeWorkspaceId.value = ''
    currentCatalog = undefined
    workspaces.value = []
    threads.value = []
    showArchived.value = false
    selectedId.value = null
    selected.value = undefined
    turns.value = []
    live.value = { approvals: [], revision: 0 }
    draft.value = ''
    draftFiles.value = []
    pending.value = undefined
    sending.value = false
    loading.value = false
    loadingOlder.value = false
    error.value = null
    threadCursor.value = null
    turnCursor.value = null
    connection.value = 'connecting'
  }

  function loadMore() {
    pageCount++
    return act(refreshList)
  }

  async function rename(title: string) {
    const id = selectedId.value
    if (!id || !title.trim()) return false
    try {
      await api.rename(activeWorkspaceId.value, id, title)
      if (selectedId.value === id && selected.value) selected.value = { ...selected.value, name: title }
      syncList()
      return true
    } catch (cause) {
      error.value = asError(cause)
      return false
    }
  }

  function interrupt() {
    const id = selectedId.value
    if (id) return act(() => api.interrupt(activeWorkspaceId.value, id))
  }

  function decide(approvalId: string, accept: boolean) {
    const id = selectedId.value
    if (id) return act(() => api.decide(activeWorkspaceId.value, id, approvalId, accept))
  }

  return {
    workspace,
    workspaces,
    activeWorkspaceId,
    addWorkspace,
    closeWorkspace,
    switchWorkspace,
    threads,
    showArchived,
    setArchiveView,
    changeThread,
    threadCursor,
    selectedId,
    selected,
    turns,
    turnCursor,
    live,
    draft,
    draftFiles,
    attachFiles,
    removeAttachment,
    canSend,
    pending,
    navigation,
    connection,
    error,
    sending,
    loading,
    loadingOlder,
    pendingMessage,
    active,
    messages,
    threadTitle,
    start,
    stop,
    navigate,
    loadMore,
    loadEarlier,
    send,
    rename,
    interrupt,
    decide,
  }
})
