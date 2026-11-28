import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type { RouteLocationNormalizedLoaded, RouteLocationRaw, Router } from 'vue-router'
import type { LiveThread, Thread, Turn, Workspace } from '../../shared/chat.ts'
import { api, unauthorizedEvent } from '../api.ts'
import { preference, remember } from './preferences.ts'

export const titleFor = (thread: Thread) => thread.name || thread.preview || 'New conversation'
const workspaceKey = 'codex-inbox.workspace'

function inboxLocation(
  workspaceId: string,
  threadId: string | null,
  query: RouteLocationNormalizedLoaded['query'],
): RouteLocationRaw {
  return threadId
    ? { name: 'conversation', params: { workspaceId, threadId }, query }
    : { name: 'workspace', params: { workspaceId }, query }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
const byId = <T extends { id: string }>(entries: T[]) => [
  ...new Map(entries.map((entry) => [entry.id, entry])).values(),
]

export const useInbox = defineStore('inbox', () => {
  const workspaces = ref<Workspace[]>([])
  const activeWorkspaceId = ref('')
  const workspace = computed(() => workspaces.value.find((entry) => entry.id === activeWorkspaceId.value)?.path || '')
  let router: Router | undefined
  let stopRoute: (() => void) | undefined
  const threads = ref<Thread[]>([])
  const threadCursor = ref<string | null>(null)
  const selectedId = ref<string | null>(null)
  const selected = ref<Thread>()
  const turns = ref<Turn[]>([])
  const turnCursor = ref<string | null>(null)
  const live = ref<LiveThread>({ approvals: [], revision: 0 })
  const draft = ref('')
  const pending = ref<{ version: number; text: string }>()
  const navigation = ref(0)
  const pendingMessage = computed(() => (pending.value?.version === navigation.value ? pending.value.text : ''))
  const connection = ref<'connecting' | 'online' | 'offline'>('connecting')
  const error = ref('')
  const sending = ref(false)
  const loading = ref(false)
  const loadingOlder = ref(false)
  let events: EventSource | undefined
  let listTimer: ReturnType<typeof setTimeout> | undefined
  let pageCount = 1
  let listRequest = 0
  let lifecycle = 0

  const active = computed(() => live.value.turn?.status === 'inProgress')
  const allTurns = computed(() => byId([...turns.value, ...(live.value.turn ? [live.value.turn] : [])]))
  const messages = computed(() => allTurns.value.flatMap((turn) => turn.messages).filter((message) => message.text))
  const threadTitle = computed(() => (selected.value ? titleFor(selected.value) : 'New conversation'))

  function acceptLive(state: LiveThread) {
    if (state.revision >= live.value.revision) live.value = state
  }

  async function refreshList() {
    const workspaceId = activeWorkspaceId.value
    if (!workspaceId) return
    const request = ++listRequest
    let cursor: string | null = null
    const entries: Thread[] = []
    for (let page = 0; page < pageCount; page++) {
      const result = await api.threads(workspaceId, cursor ?? undefined)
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
    listTimer = setTimeout(() => void refreshList().catch((cause) => (error.value = errorText(cause))), 350)
  }

  async function openThread(id: string | null) {
    const version = ++navigation.value
    selectedId.value = id
    selected.value = threads.value.find((thread) => thread.id === id)
    live.value = { approvals: [], revision: 0 }
    turns.value = []
    turnCursor.value = null
    draft.value = ''
    error.value = ''
    loading.value = Boolean(id)
    loadingOlder.value = false
    if (!id) return
    try {
      const history = await api.history(activeWorkspaceId.value, id)
      if (version !== navigation.value) return
      selected.value = history.thread
      turns.value = history.turns.reverse()
      turnCursor.value = history.nextCursor
      acceptLive(history.live)
    } catch (cause) {
      if (version === navigation.value) error.value = errorText(cause)
    } finally {
      if (version === navigation.value) loading.value = false
    }
  }

  function goTo(workspaceId: string, threadId: string | null, replace = false) {
    if (!router) return
    const destination = inboxLocation(workspaceId, threadId, router.currentRoute.value.query)
    const run = lifecycle
    const result = replace ? router.replace(destination) : router.push(destination)
    void result.catch((cause) => {
      if (run === lifecycle) error.value = errorText(cause)
    })
  }

  function navigate(id: string | null) {
    if (!activeWorkspaceId.value) return
    if (id === null && selectedId.value === null) void openThread(null)
    else goTo(activeWorkspaceId.value, id)
  }

  function applyRoute(route: RouteLocationNormalizedLoaded, defaultWorkspaceId: string) {
    const legacy = route.name === 'home' ? new URLSearchParams(route.hash.slice(1)) : null
    const requested = typeof route.params.workspaceId === 'string' ? route.params.workspaceId : legacy?.get('workspace')
    const thread = typeof route.params.threadId === 'string' ? route.params.threadId : legacy?.get('thread') || null
    const saved = preference(workspaceKey)
    const workspace = workspaces.value.find(
      (entry) => entry.id === (requested || (thread ? defaultWorkspaceId : saved)),
    )
    const workspaceId = workspace?.id ?? defaultWorkspaceId
    const selectedThread = !requested || workspace ? thread : null
    if (route.name === 'home' || !workspace) {
      goTo(workspaceId, selectedThread, true)
      return
    }
    if (workspaceId !== activeWorkspaceId.value) activateWorkspace(workspaceId, selectedThread)
    else if (selectedThread !== selectedId.value) void openThread(selectedThread)
  }

  function activateWorkspace(id: string, thread: string | null) {
    if (!id) return
    activeWorkspaceId.value = id
    remember(workspaceKey, id)
    ++listRequest
    pageCount = 1
    clearTimeout(listTimer)
    threads.value = []
    threadCursor.value = null
    void openThread(thread)
    connect(id)
    void refreshList().catch((cause) => {
      if (activeWorkspaceId.value === id) error.value = errorText(cause)
    })
  }

  function switchWorkspace(id: string) {
    if (id === activeWorkspaceId.value || !workspaces.value.some((entry) => entry.id === id)) return
    goTo(id, null)
  }

  async function addWorkspace(path: string) {
    const entry = await api.addWorkspace(path)
    if (!workspaces.value.some((workspace) => workspace.id === entry.id)) {
      workspaces.value = [...workspaces.value, entry]
    }
    switchWorkspace(entry.id)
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
      if (version === navigation.value) error.value = errorText(cause)
    } finally {
      if (version === navigation.value) loadingOlder.value = false
    }
  }

  async function send() {
    const text = draft.value.trim()
    if (!activeWorkspaceId.value || !text || sending.value || active.value || loading.value) return
    const id = selectedId.value
    const workspaceId = activeWorkspaceId.value
    const version = navigation.value
    const run = lifecycle
    sending.value = true
    pending.value = { version, text }
    draft.value = ''
    error.value = ''
    try {
      const result = await api.send(workspaceId, text, id ?? undefined)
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
          if (version === navigation.value) error.value = errorText(cause)
        })
      }
      if (workspaceId === activeWorkspaceId.value) syncList()
    } catch (cause) {
      if (version === navigation.value) {
        if (!draft.value) draft.value = text
        error.value = errorText(cause)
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
    selected.value = result.thread
    turns.value = byId([...turns.value, ...result.turns.reverse()])
    // Keep the earlier cursor when the user has already paged back.
    if (!turnCursor.value && turns.value.length <= result.turns.length) turnCursor.value = result.nextCursor
    acceptLive(result.live)
  }

  function connect(workspaceId: string) {
    events?.close()
    connection.value = 'connecting'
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
        void refreshList().catch((cause) => (error.value = errorText(cause)))
        const id = selectedId.value
        if (id) void refreshCurrent(id).catch((cause) => (error.value = errorText(cause)))
      }
    }
    stream.onerror = () => {
      if (stream !== events) return
      connection.value = 'offline'
      void api.auth().then(
        (status) => {
          if (stream === events && !status.signedIn) window.dispatchEvent(new Event(unauthorizedEvent))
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
  }

  async function act(action: () => Promise<unknown>) {
    error.value = ''
    try {
      await action()
    } catch (cause) {
      error.value = errorText(cause)
    }
  }

  async function start(appRouter: Router) {
    const run = ++lifecycle
    router = appRouter
    try {
      const catalog = await api.workspaces()
      if (run !== lifecycle) return
      workspaces.value = catalog.workspaces
      stopRoute = watch(appRouter.currentRoute, (route) => applyRoute(route, catalog.defaultId), { immediate: true })
    } catch (cause) {
      if (run === lifecycle) error.value = errorText(cause)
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
    workspaces.value = []
    threads.value = []
    selectedId.value = null
    selected.value = undefined
    turns.value = []
    live.value = { approvals: [], revision: 0 }
    draft.value = ''
    pending.value = undefined
    sending.value = false
    loading.value = false
    loadingOlder.value = false
    error.value = ''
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
      error.value = errorText(cause)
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
    switchWorkspace,
    threads,
    threadCursor,
    selectedId,
    selected,
    turns,
    turnCursor,
    live,
    draft,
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
