import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef, watch } from 'vue'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import type { ApprovalMode, GenerationOptions, LiveThread, Message, SendOptions, Thread, ThreadAction, Workspace, WorkspaceCatalog, WorkspaceOrderEdge } from '../../shared/chat.ts'
import { attachmentLimitError, attachmentName } from '../../shared/attachments.ts'
import { AppError } from '../../shared/errors.ts'
import { api } from '../api.ts'
import { asError, t } from '../i18n/index.ts'
import { inboxLocation, showsChat } from '../inbox-routes.ts'
import type { InboxView } from '../inbox-routes.ts'
import { mergeLatest } from './history.ts'
import type { HistoryWindow } from './history.ts'
import { preference, remember } from './preferences.ts'

export const titleFor = (thread: Thread) => thread.name || thread.preview || t('newConversation')
const workspaceKey = 'code-inbox.workspace'
const approvalModePrefix = 'code-inbox.approval-mode.'
const approvalModeKey = (workspaceId: string) => approvalModePrefix + workspaceId
const draftKey = (workspaceId: string, threadId: string | null) => workspaceId + '/' + (threadId ?? '')

interface Draft {
  text: string
  files: File[]
  generation?: GenerationOptions
  receipt?: { id: string; text: string; files: File[] }
}

interface Submission {
  key: string
  version: number
  message: Message
  generation?: GenerationOptions
  confirmed?: true
}

const emptyDraft: Draft = { text: '', files: [] }
const defaultGeneration: Readonly<GenerationOptions> = {}

function newMessageReceipt() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('')
}

const byId = <T extends { id: string }>(entries: T[]) => [
  ...new Map(entries.map((entry) => [entry.id, entry])).values(),
]

const isUserMessage = (message: Message) => message.role === 'user' && Boolean(message.text || message.attachments?.length)

export const useInbox = defineStore('inbox', () => {
  const workspaces = ref<Workspace[]>([])
  const activeWorkspaceId = ref('')
  const workspaceApprovalModes = shallowReactive(new Map<string, { mode: ApprovalMode; saved: string | null }>())
  const approvalMode = computed(() => workspaceApprovalModes.get(activeWorkspaceId.value)?.mode ?? 'on-request')
  let currentCatalog: WorkspaceCatalog | undefined
  const workspace = computed(() => workspaces.value.find((entry) => entry.id === activeWorkspaceId.value)?.path || '')
  let router: Router | undefined
  let stopRoute: (() => void) | undefined
  const threads = ref<Thread[]>([])
  const showArchived = ref(false)
  const threadCursor = ref<string | null>(null)
  const selectedId = ref<string | null>(null)
  const selected = ref<Thread>()
  const history = shallowRef<HistoryWindow>({ turns: [], nextCursor: null })
  const turns = computed(() => history.value.turns)
  const turnCursor = computed(() => history.value.nextCursor)
  const live = ref<LiveThread>({ approvals: [], revision: 0 })
  const drafts = shallowReactive(new Map<string, Draft>())
  const currentDraftKey = computed(() => draftKey(activeWorkspaceId.value, selectedId.value))
  const currentDraft = computed(() => drafts.get(currentDraftKey.value) ?? emptyDraft)
  const draft = computed({
    get: () => currentDraft.value.text,
    set: (text: string) => {
      if (!draftSending.value) saveDraft(currentDraftKey.value, { ...currentDraft.value, text })
    },
  })
  const draftFiles = computed(() => currentDraft.value.files)
  const submission = shallowRef<Submission>()
  const acceptedMessages = shallowReactive(new Map<string, { message: Message; turnId: string }>())
  const draftSending = computed(() => submission.value?.key === currentDraftKey.value)
  const draftGeneration = computed({
    get: () => (draftSending.value ? submission.value?.generation : currentDraft.value.generation) ?? defaultGeneration,
    set: (generation: GenerationOptions) => {
      if (draftSending.value || active.value || loading.value) return
      saveDraft(currentDraftKey.value, { ...currentDraft.value, generation })
    },
  })
  const navigation = ref(0)
  const connection = ref<'connecting' | 'online' | 'offline'>('connecting')
  const error = ref<Error | null>(null)
  const loading = ref(false)
  const loadingOlder = ref(false)
  let events: EventSource | undefined
  let listTimer: ReturnType<typeof setTimeout> | undefined
  let pageCount = 1
  let listRequest = 0
  let historyRequest = 0
  let lifecycle = 0

  const active = computed(() => live.value.turn?.status === 'inProgress')
  const canSend = computed(() => Boolean(activeWorkspaceId.value && !showArchived.value && !submission.value
    && !active.value && !loading.value && (draft.value.trim() || draftFiles.value.length)))
  const allTurns = computed(() => {
    const turn = live.value.turn
    if (!turn) return turns.value
    const storedInput = turn.messages.some(isUserMessage)
      ? undefined
      : turns.value.find((stored) => stored.id === turn.id)?.messages.filter(isUserMessage)
    const current = storedInput?.length ? { ...turn, messages: [...storedInput, ...turn.messages] } : turn
    return byId([...turns.value, current])
  })
  const acceptedMessage = computed(() => acceptedMessages.get(currentDraftKey.value))
  const acceptedTurn = computed(() => allTurns.value.find((turn) => turn.id === acceptedMessage.value?.turnId))
  const hasStoredInput = computed(() => acceptedTurn.value?.messages.some(isUserMessage))
  watch([acceptedMessage, hasStoredInput], ([, stored]) => {
    if (stored) acceptedMessages.delete(currentDraftKey.value)
  })
  const outgoingMessage = computed(() => {
    const attempt = submission.value
    if (attempt?.key === currentDraftKey.value && (selectedId.value || attempt.version === navigation.value)) {
      if (!attempt.confirmed || !selectedId.value) {
        const observed = live.value.turnReceiptId === attempt.message.id ? live.value.turn : undefined
        const turn = observed && allTurns.value.find((turn) => turn.id === observed.id)
        if (turn?.messages.some(isUserMessage)) return
        return { message: attempt.message, turnId: turn?.id, sending: !attempt.confirmed && !observed }
      }
    }
    const accepted = acceptedMessage.value
    if (accepted && !hasStoredInput.value) {
      return { message: accepted.message, turnId: acceptedTurn.value?.id, sending: false }
    }
  })
  const threadTitle = computed(() => (
    selected.value ? titleFor(selected.value) : t(showArchived.value ? 'archivedConversations' : 'newConversation')
  ))

  function saveDraft(key: string, value: Draft) {
    if (value.text || value.files.length || value.generation?.model || value.generation?.effort) drafts.set(key, value)
    else drafts.delete(key)
  }

  function acceptLive(state: LiveThread, rememberPrevious = true) {
    if (state.revision < live.value.revision) return
    const previous = live.value.turn
    if (rememberPrevious && previous && previous.status !== 'inProgress' && state.turn && previous.id !== state.turn.id) {
      history.value = { ...history.value, turns: byId([...turns.value, previous]) }
    }
    live.value = state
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

  function openThread(id: string | null) {
    ++navigation.value
    selectedId.value = id
    selected.value = threads.value.find((thread) => thread.id === id)
    live.value = { approvals: [], revision: 0 }
    history.value = { turns: [], nextCursor: null }
    error.value = null
    loading.value = Boolean(id)
    loadingOlder.value = false
    if (id) void refreshCurrent()
  }

  function goTo(
    workspaceId: string,
    view: InboxView,
    { replace = false, archived = showArchived.value } = {},
  ) {
    if (!router) return
    const query = { ...router.currentRoute.value.query }
    if (workspaceId && archived) query.archived = '1'
    else delete query.archived
    const destination = inboxLocation(workspaceId, view, query)
    const run = lifecycle
    const result = replace ? router.replace(destination) : router.push(destination)
    return result.catch((cause) => {
      if (run === lifecycle) error.value = asError(cause)
    })
  }

  function openConversation(threadId: string) {
    if (activeWorkspaceId.value) return goTo(activeWorkspaceId.value, { threadId })
  }

  function newConversation() {
    if (activeWorkspaceId.value) return goTo(activeWorkspaceId.value, 'draft', { archived: false })
  }

  function showConversationList() {
    const route = router?.currentRoute.value
    const workspaceId = route?.params.workspaceId
    if (route && showsChat(route) && typeof workspaceId === 'string') {
      return goTo(workspaceId, 'workspace', { archived: route.query.archived === '1' })
    }
  }

  function setArchiveView(archived: boolean) {
    if (activeWorkspaceId.value) return goTo(activeWorkspaceId.value, 'workspace', { archived })
  }

  function applyRoute(route: RouteLocationNormalizedLoaded, previousRoute?: RouteLocationNormalizedLoaded) {
    if (!currentCatalog) return
    const { defaultId } = currentCatalog
    const requested = typeof route.params.workspaceId === 'string' ? route.params.workspaceId : preference(workspaceKey)
    const thread = typeof route.params.threadId === 'string' ? route.params.threadId : null
    const workspace = workspaces.value.find((entry) => entry.id === requested)
    const workspaceId = workspace?.id ?? defaultId
    if (!workspaceId) {
      showArchived.value = false
      if (activeWorkspaceId.value) activateWorkspace('', null)
      if (route.name !== 'home' || route.query.archived) void goTo('', 'workspace', { replace: true })
      return
    }
    const archived = route.query.archived === '1'
    if (route.name === 'home' || !workspace) {
      void goTo(workspaceId, 'workspace', { replace: true, archived })
      return
    }
    if (route.name === 'draft' && archived) {
      void goTo(workspaceId, 'draft', { replace: true, archived: false })
      return
    }
    const archiveViewChanged = archived !== showArchived.value
    showArchived.value = archived
    if (workspaceId !== activeWorkspaceId.value) activateWorkspace(workspaceId, thread)
    else {
      if (archiveViewChanged) resetList()
      const draftViewChanged = previousRoute && (route.name === 'draft') !== (previousRoute.name === 'draft')
      if (archiveViewChanged || thread !== selectedId.value || (!thread && draftViewChanged)) openThread(thread)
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

  function applyStoredApprovalMode(id: string, saved: string | null) {
    const current = workspaceApprovalModes.get(id)
    if (current?.saved === saved) return current.mode
    const storedMode = saved === 'never' || saved === 'full-access' ? saved : 'on-request'
    // A persisted choice can be restored on load. An open tab must opt into an elevation itself.
    const mode = current && storedMode === 'full-access' ? current.mode : storedMode
    workspaceApprovalModes.set(id, { mode, saved })
    if (mode !== storedMode && id === activeWorkspaceId.value) error.value = new AppError('approvalModeChanged')
    return mode
  }

  function syncApprovalMode(id: string) {
    return applyStoredApprovalMode(id, preference(approvalModeKey(id), workspaceApprovalModes.get(id)?.saved))
  }

  function syncApprovalStorage(event: StorageEvent) {
    if (event.storageArea !== localStorage) return
    if (event.key === null) {
      for (const id of workspaceApprovalModes.keys()) applyStoredApprovalMode(id, null)
      return
    }
    if (!event.key.startsWith(approvalModePrefix)) return
    const id = event.key.slice(approvalModePrefix.length)
    if (workspaceApprovalModes.has(id)) applyStoredApprovalMode(id, event.newValue)
  }

  function activateWorkspace(id: string, thread: string | null) {
    if (id) syncApprovalMode(id)
    activeWorkspaceId.value = id
    remember(workspaceKey, id)
    void openThread(thread)
    resetList()
    connect(id)
  }

  function switchWorkspace(id: string) {
    if (id === activeWorkspaceId.value || !workspaces.value.some((entry) => entry.id === id)) return
    void goTo(id, 'workspace', { archived: false })
  }

  async function addWorkspace(path: string) {
    const run = lifecycle
    const catalog = await api.addWorkspace(path)
    if (run !== lifecycle) return
    updateCatalog(catalog)
    switchWorkspace(catalog.id)
  }

  function updateCatalog(catalog: WorkspaceCatalog) {
    const previousWorkspaces = workspaces.value
    workspaces.value = catalog.workspaces
    currentCatalog = catalog
    const open = new Set(catalog.workspaces.map((entry) => entry.id))
    for (const entries of [drafts, acceptedMessages]) {
      for (const key of entries.keys()) {
        if (!open.has(key.slice(0, key.indexOf('/')))) entries.delete(key)
      }
    }
    for (const { id } of previousWorkspaces) {
      if (open.has(id)) continue
      workspaceApprovalModes.delete(id)
      remember(approvalModeKey(id), null)
    }
    for (const { id } of catalog.workspaces) {
      if (!workspaceApprovalModes.has(id)) syncApprovalMode(id)
    }
  }

  function setApprovalMode(mode: ApprovalMode) {
    const id = activeWorkspaceId.value
    if (!id || active.value || draftSending.value || loading.value) return
    const saved = mode === 'on-request' ? null : mode
    const written = remember(approvalModeKey(id), saved)
    const lastSaved = written ? saved : workspaceApprovalModes.get(id)?.saved ?? null
    workspaceApprovalModes.set(id, { mode, saved: lastSaved })
    if (!written) error.value = new AppError('approvalModeNotSaved')
    else if (error.value instanceof AppError && ['approvalModeChanged', 'approvalModeNotSaved'].includes(error.value.code)) {
      error.value = null
    }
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
    void goTo(next?.id ?? catalog.defaultId ?? '', 'workspace', { replace: true })
  }

  async function moveWorkspace(id: string, edge: WorkspaceOrderEdge) {
    const run = lifecycle
    const catalog = await api.moveWorkspace(id, edge)
    if (run === lifecycle) updateCatalog(catalog)
  }

  async function loadEarlier() {
    const id = selectedId.value
    const cursor = turnCursor.value
    if (!id || !cursor || loadingOlder.value) return
    const version = navigation.value
    loadingOlder.value = true
    try {
      const earlier = await api.history(activeWorkspaceId.value, id, cursor)
      if (version !== navigation.value || cursor !== turnCursor.value) return
      history.value = {
        turns: byId([...earlier.turns.toReversed(), ...turns.value]),
        nextCursor: earlier.nextCursor,
      }
    } catch (cause) {
      if (version === navigation.value) error.value = asError(cause)
    } finally {
      if (version === navigation.value) loadingOlder.value = false
    }
  }

  function attachFiles(files: readonly File[]) {
    if (!files.length || !activeWorkspaceId.value || showArchived.value || draftSending.value) return
    const next = [...draftFiles.value, ...files]
    const limit = attachmentLimitError(next)
    if (limit) {
      error.value = new AppError(limit)
      return
    }
    saveDraft(currentDraftKey.value, { ...currentDraft.value, files: next })
    error.value = null
  }

  function removeAttachment(index: number) {
    if (draftSending.value) return
    saveDraft(currentDraftKey.value, { ...currentDraft.value, files: draftFiles.value.filter((_, position) => position !== index) })
  }

  async function send() {
    if (!canSend.value) return
    const original = currentDraft.value
    const key = currentDraftKey.value
    const text = original.text.trim()
    const files = original.files
    const id = selectedId.value
    const workspaceId = activeWorkspaceId.value
    const previousReceipt = original.receipt
    const retry = previousReceipt?.text === text && previousReceipt.files === files
    const receipt = retry ? previousReceipt.id : newMessageReceipt()
    const mode = syncApprovalMode(workspaceId)
    const options: SendOptions = {
      ...original.generation,
      approvalPolicy: mode === 'full-access' ? 'never' : mode,
      ...(mode === 'full-access' && { sandbox: 'danger-full-access' }),
    }
    const run = lifecycle
    const attempt: Submission = {
      key, version: navigation.value,
      message: { id: receipt, role: 'user', text, attachments: files.map((file) => attachmentName(file.name)) },
      generation: original.generation,
    }
    submission.value = attempt
    drafts.delete(key)
    error.value = null
    try {
      const result = await (retry
        ? api.messageReceipt(workspaceId, receipt)
        : api.send(workspaceId, text, id ?? undefined, files, options, receipt))
      if (run !== lifecycle) return
      const { turnId } = result
      if (turnId && workspaces.value.some((entry) => entry.id === workspaceId)) {
        acceptedMessages.set(draftKey(workspaceId, result.thread.id), { message: attempt.message, turnId })
      }
      submission.value = { ...attempt, confirmed: true }
      if (
        !id &&
        workspaceId === activeWorkspaceId.value &&
        !showArchived.value &&
        !threads.value.some((thread) => thread.id === result.thread.id)
      ) {
        threads.value = [result.thread, ...threads.value]
      }
      if (attempt.version === navigation.value) {
        if (!id) {
          await goTo(workspaceId, { threadId: result.thread.id }, { replace: true })
          if (run === lifecycle && workspaceId === activeWorkspaceId.value && selectedId.value === result.thread.id) {
            selected.value ??= result.thread
            acceptLive(result.live)
          }
        } else {
          if (selected.value) {
            selected.value = {
              ...selected.value,
              model: result.thread.model, modelProvider: result.thread.modelProvider, reasoningEffort: result.thread.reasoningEffort,
            }
          }
          acceptLive(result.live)
          void refreshCurrent()
        }
      }
      if (run === lifecycle && workspaceId === activeWorkspaceId.value) syncList()
    } catch (cause) {
      if (run === lifecycle && workspaces.value.some((entry) => entry.id === workspaceId)) {
        const failure = asError(cause)
        const unknown = failure instanceof AppError && failure.code === 'messageDeliveryUnknown'
        const draftReceipt = unknown ? { id: receipt, text, files } : retry ? undefined : previousReceipt
        saveDraft(key, { ...original, receipt: draftReceipt })
        if (currentDraftKey.value === key) error.value = failure
      }
    } finally {
      if (run === lifecycle) submission.value = undefined
    }
  }

  async function refreshCurrent() {
    const id = selectedId.value
    if (!id) return
    const version = navigation.value
    const request = ++historyRequest
    const revision = live.value.revision
    const isCurrent = () => version === navigation.value && request === historyRequest && id === selectedId.value
    try {
      const result = await api.history(activeWorkspaceId.value, id)
      if (!isCurrent()) return
      if (result.archived !== showArchived.value) {
        void goTo(activeWorkspaceId.value, { threadId: id }, { replace: true, archived: result.archived })
        return
      }
      history.value = mergeLatest(
        history.value,
        { turns: result.turns.toReversed(), nextCursor: result.nextCursor },
        live.value.revision > revision || live.value.revision > result.live.revision,
      )
      selected.value = result.thread
      acceptLive(result.live, false)
    } catch (cause) {
      if (isCurrent()) error.value = asError(cause)
    } finally {
      if (isCurrent()) loading.value = false
    }
  }

  function connect(workspaceId: string) {
    events?.close()
    events = undefined
    connection.value = 'connecting'
    if (!workspaceId) return
    let opened = false
    const stream = api.events(workspaceId)
    events = stream
    stream.onopen = () => {
      if (stream !== events) return
      connection.value = 'online'
      if (opened) live.value = { approvals: [], revision: 0 }
      opened = true
      syncList()
      void refreshCurrent()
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
      if (payload.threadId === selectedId.value && payload.live.revision >= live.value.revision) {
        const previous = live.value.turn
        acceptLive(payload.live)
        if (!payload.live.turn || (previous?.status === 'inProgress' && previous.id !== payload.live.turn.id)) {
          void refreshCurrent()
        }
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
    if (action === 'delete') clearConversationDraft(activeWorkspaceId.value, id)
    const movesOutOfView = action === (showArchived.value ? 'unarchive' : 'archive')
    if (action === 'delete' || movesOutOfView) {
      ++listRequest
      threads.value = threads.value.filter((thread) => thread.id !== id)
      if (router?.currentRoute.value.params.threadId === id) void goTo(activeWorkspaceId.value, 'workspace', { replace: true })
    }
    syncList()
  }

  async function changeThread(id: string, action: ThreadAction) {
    const workspaceId = activeWorkspaceId.value
    const run = lifecycle
    await api.changeThread(workspaceId, id, action)
    if (run !== lifecycle) return
    if (activeWorkspaceId.value === workspaceId) applyThreadChange(id, action)
    else if (action === 'delete') clearConversationDraft(workspaceId, id)
  }

  function clearConversationDraft(workspaceId: string, id: string) {
    const key = draftKey(workspaceId, id)
    drafts.delete(key)
    acceptedMessages.delete(key)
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
    if (typeof window !== 'undefined') window.addEventListener('storage', syncApprovalStorage)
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
    if (typeof window !== 'undefined') window.removeEventListener('storage', syncApprovalStorage)
    router = undefined
    activeWorkspaceId.value = ''
    workspaceApprovalModes.clear()
    currentCatalog = undefined
    workspaces.value = []
    threads.value = []
    showArchived.value = false
    selectedId.value = null
    selected.value = undefined
    history.value = { turns: [], nextCursor: null }
    live.value = { approvals: [], revision: 0 }
    drafts.clear()
    acceptedMessages.clear()
    submission.value = undefined
    loading.value = false
    loadingOlder.value = false
    error.value = null
    threadCursor.value = null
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
    approvalMode,
    setApprovalMode,
    addWorkspace,
    closeWorkspace,
    moveWorkspace,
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
    draftGeneration,
    draftSending,
    attachFiles,
    removeAttachment,
    canSend,
    navigation,
    connection,
    error,
    loading,
    loadingOlder,
    outgoingMessage,
    active,
    allTurns,
    threadTitle,
    start,
    stop,
    openConversation,
    newConversation,
    showConversationList,
    loadMore,
    loadEarlier,
    send,
    rename,
    interrupt,
    decide,
  }
})
