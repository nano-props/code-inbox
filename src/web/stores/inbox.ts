import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef, watch } from 'vue'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import type { ApprovalMode, GenerationOptions, LiveThread, Message, SendOptions, Thread, ThreadAction, ThreadMutation, Workspace, WorkspaceCatalog, WorkspaceEvent, WorkspaceOrderEdge } from '#/shared/chat.ts'
import { attachmentLimitError, attachmentName } from '#/shared/attachments.ts'
import { AppError } from '#/shared/errors.ts'
import { api } from '#/web/api.ts'
import { asError, t } from '#/web/i18n/index.ts'
import { inboxList, inboxLocation, showsChat } from '#/web/inbox-routes.ts'
import type { InboxList, InboxView } from '#/web/inbox-routes.ts'
import { approvalModePrefix, preference, remember, storageKeys } from '#/web/storage.ts'
import { mergeLatest } from '#/web/stores/history.ts'
import type { HistoryWindow } from '#/web/stores/history.ts'

export const titleFor = (thread: Thread) => thread.name || thread.preview || t('newConversation')
const draftKey = (workspaceId: string, threadId: string | null) => workspaceId + '/' + (threadId ?? '')

function rememberedWorkspaceView(workspaceId: string, list: InboxList = 'workspace'): InboxView {
  const threadId = workspaceId && preference(storageKeys.workspaceThread(workspaceId))
  return threadId ? { threadId, list } : list
}

function forgetWorkspaceThread(workspaceId: string, threadId: string) {
  const key = storageKeys.workspaceThread(workspaceId)
  if (preference(key) !== threadId) return false
  remember(key, null)
  return true
}

interface Draft {
  text: string
  files: File[]
  generation?: GenerationOptions
  receipt?: { id: string; text: string; files: File[] }
}

interface Submission {
  key: string
  version: number
  streamGeneration: number
  message: Message
  generation?: GenerationOptions
  accepted?: Awaited<ReturnType<typeof api.send>>
}

type LoadPhase = 'idle' | 'loading' | 'ready' | 'error'

const emptyDraft: Draft = { text: '', files: [] }
const defaultGeneration: Readonly<GenerationOptions> = {}
const emptyLive: LiveThread = { approvals: [], revision: 0 }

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
  const catalogPhase = ref<LoadPhase>('idle')
  const catalogError = shallowRef<Error | null>(null)
  const workspace = computed(() => workspaces.value.find((entry) => entry.id === activeWorkspaceId.value)?.path || '')
  let router: Router | undefined
  let stopRoute: (() => void) | undefined
  let pendingUserNavigation: Promise<unknown> | undefined
  const threads = ref<Thread[]>([])
  const threadsPhase = ref<LoadPhase>('idle')
  const threadsError = shallowRef<Error | null>(null)
  const loadingMore = ref(false)
  const listView = ref<InboxList>('workspace')
  const showArchived = computed(() => listView.value === 'archive')
  const threadCursor = ref<string | null>(null)
  const selectedId = ref<string | null>(null)
  const selected = ref<Thread>()
  const history = shallowRef<HistoryWindow>({ turns: [], nextCursor: null })
  const turns = computed(() => history.value.turns)
  const turnCursor = computed(() => history.value.nextCursor)
  const live = ref<LiveThread>(emptyLive)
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
  const conversationPhase = ref<LoadPhase>('idle')
  const conversationError = shallowRef<Error | null>(null)
  const loading = computed(() => conversationPhase.value === 'loading')
  const loadingOlder = ref(false)
  let events: EventSource | undefined
  let listJob: Promise<void> | undefined
  let pendingListRefresh = false
  let pageCount = 1
  let listReads = new AbortController()
  let historyRead: AbortController | undefined
  let metadataRevision = 0
  const threadNames = new Map<string, Extract<ThreadMutation, { type: 'threadRenamed' }>>()
  const threadPlacements = new Map<string, Extract<ThreadMutation, { type: 'threadPlacementChanged' }>>()
  let lifecycle = 0
  let streamGeneration = 0
  let resyncLive = false
  let evictedLive: LiveThread | undefined

  const active = computed(() => live.value.turn?.status === 'inProgress')
  const canSend = computed(() => Boolean(activeWorkspaceId.value && !showArchived.value && !submission.value
    && !active.value && (!selectedId.value || conversationPhase.value === 'ready')
    && (draft.value.trim() || draftFiles.value.length)))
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
      if (!attempt.accepted || !selectedId.value) {
        const observed = live.value.turnReceiptId === attempt.message.id ? live.value.turn : undefined
        const turn = observed && allTurns.value.find((turn) => turn.id === observed.id)
        if (turn?.messages.some(isUserMessage)) return
        return { message: attempt.message, turnId: turn?.id, sending: !attempt.accepted && !observed }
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

  function acceptLive(state: LiveThread, { rememberPrevious = true, fromSync = false } = {}) {
    if (state.revision < live.value.revision && !(fromSync && resyncLive)) return
    if (fromSync) resyncLive = false
    const previous = live.value.turn
    if (rememberPrevious && previous && previous.status !== 'inProgress' && state.turn && previous.id !== state.turn.id) {
      history.value = { ...history.value, turns: byId([...turns.value, previous]) }
    }
    live.value = state
  }

  function withThreadName(thread: Thread, since: number) {
    const rename = threadNames.get(thread.id)
    if (!rename || rename.revision <= since || rename.name === thread.name) return thread
    return { ...thread, name: rename.name }
  }

  function isInList(thread: Thread, since: number) {
    const placement = threadPlacements.get(thread.id)
    return !placement || placement.revision <= since ||
      placement.action === (showArchived.value ? 'archive' : 'unarchive')
  }

  function readList(append = false) {
    const workspaceId = activeWorkspaceId.value
    if (!workspaceId) return
    if (listJob) {
      pendingListRefresh = true
      return listJob
    }

    const { signal } = listReads
    const archived = showArchived.value
    const revisionAtStart = metadataRevision
    if (threadsPhase.value !== 'ready') threadsPhase.value = 'loading'
    threadsError.value = null
    listJob = (async () => {
      try {
        let cursor = append ? threadCursor.value : null
        const pageLimit = append ? 1 : pageCount
        const entries: Thread[] = []
        let pages = 0
        do {
          const page = await api.threads(workspaceId, cursor ?? undefined, archived, signal)
          if (signal.aborted) return
          entries.push(...page.data)
          cursor = page.nextCursor
          pages++
        } while (cursor && pages < pageLimit)
        // An event can update an earlier page while a later page is loading.
        const rows = entries.filter((thread) => isInList(thread, revisionAtStart))
          .map((thread) => withThreadName(thread, revisionAtStart))
        threads.value = byId(append ? [...threads.value, ...rows] : rows)
        pageCount = append ? pageCount + pages : pages
        threadCursor.value = cursor
        threadsPhase.value = 'ready'
      } catch (cause) {
        if (signal.aborted) return
        if (threadsPhase.value === 'loading') {
          threadsPhase.value = 'error'
          threadsError.value = asError(cause)
        } else {
          error.value = asError(cause)
        }
      }
    })().finally(() => {
      if (signal.aborted) return
      listJob = undefined
      loadingMore.value = false
      if (!pendingListRefresh) return
      pendingListRefresh = false
      return refreshList()
    })
    return listJob
  }

  function refreshList() {
    return readList()
  }

  function openThread(id: string | null) {
    const attempt = submission.value
    const seed = id && !showArchived.value && attempt?.version === navigation.value
      && attempt.key === draftKey(activeWorkspaceId.value, null) && attempt.accepted?.thread.id === id
      ? attempt.accepted
      : undefined
    const seedLive = attempt?.streamGeneration === streamGeneration ? seed?.live : undefined
    ++navigation.value
    cancelHistoryRead()
    selectedId.value = id
    selected.value = seed?.thread ?? threads.value.find((thread) => thread.id === id)
    if (selected.value) remember(storageKeys.workspaceThread(activeWorkspaceId.value), selected.value.id)
    live.value = seedLive ?? emptyLive
    resyncLive = false
    evictedLive = undefined
    history.value = { turns: [], nextCursor: null }
    error.value = null
    conversationError.value = null
    conversationPhase.value = seedLive ? 'ready' : id ? 'loading' : 'idle'
    loadingOlder.value = false
    if (id) void refreshCurrent()
  }

  function goTo(
    workspaceId: string,
    view: InboxView,
    { replace = false, reportError = true } = {},
  ) {
    if (!router) return
    const destination = inboxLocation(workspaceId, view)
    const run = lifecycle
    const result = replace ? router.replace(destination) : router.push(destination)
    return result.catch((cause) => {
      const failure = asError(cause)
      if (reportError && run === lifecycle) error.value = failure
      return failure
    })
  }

  function trackUserNavigation<T>(pending: Promise<T> | undefined) {
    if (!pending) return
    pendingUserNavigation = pending
    return pending.finally(() => {
      if (pendingUserNavigation === pending) pendingUserNavigation = undefined
    })
  }

  function watchHistoryNavigation(appRouter: Router) {
    let finish: (() => void) | undefined
    const unlisten = appRouter.options.history.listen((destination) => {
      finish?.()
      const path = appRouter.resolve(destination).fullPath
      const { promise, resolve } = Promise.withResolvers<void>()
      const complete = (route: RouteLocationNormalizedLoaded) => {
        if (route.fullPath === path || route.redirectedFrom?.fullPath === path) finish?.()
      }
      const removeAfter = appRouter.afterEach(complete)
      const removeError = appRouter.onError((_error, route) => complete(route))
      finish = () => {
        removeAfter()
        removeError()
        finish = undefined
        resolve()
      }
      void trackUserNavigation(promise)
    })
    return () => {
      unlisten()
      finish?.()
    }
  }

  function openConversation(threadId: string) {
    if (activeWorkspaceId.value) {
      return trackUserNavigation(goTo(activeWorkspaceId.value, { threadId, list: listView.value }))
    }
  }

  function newConversation() {
    if (activeWorkspaceId.value) return trackUserNavigation(goTo(activeWorkspaceId.value, 'draft'))
  }

  function showConversationList() {
    const route = router?.currentRoute.value
    const workspaceId = route?.params.workspaceId
    if (route && showsChat(route) && typeof workspaceId === 'string') {
      return trackUserNavigation(goTo(workspaceId, inboxList(route)))
    }
  }

  function setArchiveView(archived: boolean) {
    if (activeWorkspaceId.value) {
      return trackUserNavigation(goTo(activeWorkspaceId.value, archived ? 'archive' : 'workspace'))
    }
  }

  function applyRoute(route: RouteLocationNormalizedLoaded, previousRoute?: RouteLocationNormalizedLoaded) {
    if (!currentCatalog) return
    const { defaultId } = currentCatalog
    const requested = typeof route.params.workspaceId === 'string' ? route.params.workspaceId : preference(storageKeys.workspace)
    const thread = typeof route.params.threadId === 'string' ? route.params.threadId : null
    const workspace = workspaces.value.find((entry) => entry.id === requested)
    const workspaceId = workspace?.id ?? defaultId
    if (!workspaceId) {
      listView.value = 'workspace'
      if (activeWorkspaceId.value) activateWorkspace('', null)
      if (route.name !== 'home') return goTo('', 'workspace', { replace: true })
      return
    }
    const list = inboxList(route)
    if (route.name === 'home' || !workspace) {
      return goTo(workspaceId, rememberedWorkspaceView(workspaceId, list), { replace: true })
    }
    const listChanged = list !== listView.value
    listView.value = list
    if (workspaceId !== activeWorkspaceId.value) activateWorkspace(workspaceId, thread)
    else {
      if (listChanged) resetList()
      const draftViewChanged = previousRoute && (route.name === 'draft') !== (previousRoute.name === 'draft')
      if (listChanged || thread !== selectedId.value || (!thread && draftViewChanged)) openThread(thread)
    }
  }

  function cancelListReads() {
    listReads.abort()
    listReads = new AbortController()
    listJob = undefined
    pendingListRefresh = false
    loadingMore.value = false
  }

  function resetList() {
    cancelListReads()
    pageCount = 1
    threads.value = []
    threadCursor.value = null
    threadsPhase.value = activeWorkspaceId.value ? 'loading' : 'idle'
    threadsError.value = null
    void refreshList()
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
    return applyStoredApprovalMode(id, preference(storageKeys.approvalMode(id), workspaceApprovalModes.get(id)?.saved))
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
    remember(storageKeys.workspace, id || null)
    ++streamGeneration
    resetThreadMutations()
    connect(id)
    resetList()
    openThread(thread)
  }

  function switchWorkspace(id: string) {
    if (!router || !workspaces.value.some((entry) => entry.id === id)) return
    // A duplicate navigation cancels an earlier workspace switch that has yet to commit.
    const route = router.currentRoute.value
    const pending = route.params.workspaceId === id ? router.push(route.fullPath) : goTo(id, rememberedWorkspaceView(id))
    return trackUserNavigation(pending)
  }

  async function waitForUserNavigation(signal: AbortSignal) {
    // Let the user's navigation commit and abort the old history read before correcting its route.
    while (pendingUserNavigation && !signal.aborted) await pendingUserNavigation
  }

  async function addWorkspace(path: string) {
    const run = lifecycle
    const catalog = await api.addWorkspace(path)
    if (run !== lifecycle) return
    updateCatalog(catalog)
    void switchWorkspace(catalog.id)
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
      remember(storageKeys.approvalMode(id), null)
      remember(storageKeys.workspaceThread(id), null)
      remember(storageKeys.workspaceFiles(id), null)
    }
    for (const { id } of catalog.workspaces) {
      if (!workspaceApprovalModes.has(id)) syncApprovalMode(id)
    }
  }

  function setApprovalMode(mode: ApprovalMode) {
    const id = activeWorkspaceId.value
    if (!id || active.value || draftSending.value || loading.value) return
    const saved = mode === 'on-request' ? null : mode
    const written = remember(storageKeys.approvalMode(id), saved)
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
    const nextId = next?.id ?? catalog.defaultId ?? ''
    void trackUserNavigation(goTo(nextId, rememberedWorkspaceView(nextId, listView.value), { replace: true }))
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
      key, version: navigation.value, streamGeneration,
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
      submission.value = { ...attempt, accepted: result }
      if (
        !id &&
        workspaceId === activeWorkspaceId.value &&
        !showArchived.value &&
        !threads.value.some((thread) => thread.id === result.thread.id)
      ) {
        threads.value = [withThreadName(result.thread, 0), ...threads.value]
      }
      if (workspaceId === activeWorkspaceId.value && connection.value !== 'online') void refreshList()
      if (attempt.version === navigation.value) {
        if (!id) {
          await goTo(workspaceId, { threadId: result.thread.id, list: 'workspace' }, { replace: true })
        } else {
          if (selected.value) {
            selected.value = {
              ...selected.value,
              model: result.thread.model, modelProvider: result.thread.modelProvider, reasoningEffort: result.thread.reasoningEffort,
            }
          }
          if (attempt.streamGeneration === streamGeneration) acceptLive(result.live)
          void refreshCurrent()
        }
      }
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

  function cancelHistoryRead() {
    historyRead?.abort()
    historyRead = undefined
  }

  async function refreshCurrent() {
    const id = selectedId.value
    if (!id) return
    const workspaceId = activeWorkspaceId.value
    historyRead?.abort()
    const read = new AbortController()
    historyRead = read
    const { signal } = read
    const revision = live.value.revision
    const metadataAtStart = metadataRevision
    if (conversationPhase.value === 'error') conversationPhase.value = 'loading'
    conversationError.value = null
    try {
      const result = await api.history(workspaceId, id, undefined, signal)
      if (pendingUserNavigation) await waitForUserNavigation(signal)
      if (signal.aborted) return
      const placement = threadPlacements.get(id)
      const action = placement && placement.revision > metadataAtStart ? placement.action : undefined
      if (action === 'delete') return
      if (!selected.value) remember(storageKeys.workspaceThread(workspaceId), id)
      const archived = action ? action === 'archive' : result.archived
      const list = archived ? 'archive' : 'workspace'
      if (list !== listView.value) {
        const failure = await goTo(workspaceId, { threadId: id, list }, {
          replace: true, reportError: false,
        })
        if (!signal.aborted && failure) throw failure
        return
      }
      const snapshot = evictedLive && !result.live.turn && result.live.revision < evictedLive.revision
        ? evictedLive : result.live
      evictedLive = undefined
      history.value = mergeLatest(
        history.value,
        { turns: result.turns.toReversed(), nextCursor: result.nextCursor },
        !resyncLive && (live.value.revision > revision || live.value.revision > snapshot.revision),
      )
      selected.value = withThreadName(result.thread, metadataAtStart)
      acceptLive(snapshot, { rememberPrevious: false, fromSync: true })
      conversationPhase.value = 'ready'
    } catch (cause) {
      if (signal.aborted) return
      if (cause instanceof AppError && (cause.code === 'wrongWorkspace' || cause.code === 'threadNotFound')
        && forgetWorkspaceThread(workspaceId, id)) {
        if (pendingUserNavigation) await waitForUserNavigation(signal)
        if (signal.aborted) return
        const failure = await goTo(workspaceId, listView.value, { replace: true, reportError: false })
        if (signal.aborted || !failure) return
      }
      if (loading.value) {
        conversationPhase.value = 'error'
        conversationError.value = asError(cause)
      } else if (evictedLive || resyncLive) {
        conversationError.value = asError(cause)
      } else {
        error.value = asError(cause)
      }
    }
  }

  function applyLiveSnapshot(threadId: string, snapshot: LiveThread) {
    const latestRevision = Math.max(live.value.revision, evictedLive?.revision ?? 0)
    if (threadId !== selectedId.value || (!resyncLive && snapshot.revision < latestRevision)) return

    const previous = live.value.turn
    // Keep the visible turn until history supplies its replacement.
    evictedLive = !snapshot.turn && previous ? snapshot : undefined
    if (!evictedLive) {
      acceptLive(snapshot, { fromSync: true })
      if (!loading.value && conversationPhase.value === 'ready') conversationError.value = null
    }
    if (!snapshot.turn || (previous?.status === 'inProgress' && previous.id !== snapshot.turn.id)) {
      void refreshCurrent()
    }
  }

  function connect(workspaceId: string) {
    events?.close()
    events = undefined
    connection.value = 'connecting'
    if (!workspaceId) return
    let checkingCatalog = false
    const stream = api.events(workspaceId)
    events = stream
    stream.onopen = () => {
      if (stream !== events) return
      ++streamGeneration
      resyncLive = true
      evictedLive = undefined
      resetThreadMutations()
      connection.value = 'online'
      // HTTP may have reached an earlier server before this subscription opened.
      cancelListReads()
      void refreshList()
      void refreshCurrent()
    }
    stream.onerror = () => {
      if (stream !== events) return
      connection.value = 'offline'
      if (checkingCatalog) return
      checkingCatalog = true
      const previousCatalog = currentCatalog
      void api.workspaces().then(
        (catalog) => {
          if (stream !== events || currentCatalog !== previousCatalog) return
          if (catalog.workspaces.some((workspace) => workspace.id === workspaceId)) return
          updateCatalog(catalog)
          if (router) applyRoute(router.currentRoute.value)
        },
        () => {},
      ).finally(() => { checkingCatalog = false })
    }
    stream.onmessage = (event) => {
      if (stream !== events) return
      const update = JSON.parse(event.data) as WorkspaceEvent
      switch (update.type) {
        case 'live':
          applyLiveSnapshot(update.threadId, update.live)
          break
        case 'threadListInvalidated':
          if (!showArchived.value) void refreshList()
          break
        case 'threadRenamed':
        case 'threadPlacementChanged':
          applyThreadMutation(update)
          break
      }
    }
  }

  function resetThreadMutations() {
    metadataRevision = 0
    threadNames.clear()
    threadPlacements.clear()
  }

  function applyThreadMutation(mutation: ThreadMutation) {
    const { threadId, revision } = mutation
    metadataRevision = Math.max(metadataRevision, revision)
    if (mutation.type === 'threadRenamed') {
      if ((threadNames.get(threadId)?.revision ?? 0) >= revision) return
      threadNames.set(threadId, mutation)
      threads.value = threads.value.map((thread) => thread.id === threadId ? withThreadName(thread, 0) : thread)
      if (selected.value?.id === threadId) selected.value = withThreadName(selected.value, 0)
      return
    }

    if ((threadPlacements.get(threadId)?.revision ?? 0) >= revision) return
    threadPlacements.set(threadId, mutation)
    if (mutation.action === 'delete') clearDeletedConversation(activeWorkspaceId.value, threadId)
    const entersList = mutation.action === (showArchived.value ? 'archive' : 'unarchive')
    if (!entersList) {
      threads.value = threads.value.filter((thread) => thread.id !== threadId)
      if (router?.currentRoute.value.params.threadId === threadId) {
        void goTo(activeWorkspaceId.value, listView.value, { replace: true })
      }
    }
    void refreshList()
  }

  function canApplyMutationResponse(generation: number) {
    return generation === streamGeneration && connection.value !== 'offline'
  }

  async function changeThread(id: string, action: ThreadAction) {
    const workspaceId = activeWorkspaceId.value
    const run = lifecycle
    const generation = streamGeneration
    const mutation = await api.changeThread(workspaceId, id, action)
    if (run !== lifecycle) return
    const sameWorkspace = workspaceId === activeWorkspaceId.value
    if (sameWorkspace && canApplyMutationResponse(generation)) {
      applyThreadMutation(mutation)
      return
    }
    if (action === 'delete') clearDeletedConversation(workspaceId, id)
    if (!sameWorkspace) return
    void refreshList()
    if (id !== selectedId.value) return
    if (action === 'delete') void goTo(workspaceId, listView.value, { replace: true })
    else void refreshCurrent()
  }

  function clearDeletedConversation(workspaceId: string, id: string) {
    const key = draftKey(workspaceId, id)
    drafts.delete(key)
    acceptedMessages.delete(key)
    forgetWorkspaceThread(workspaceId, id)
  }

  async function act(action: () => Promise<unknown>) {
    error.value = null
    try {
      await action()
    } catch (cause) {
      error.value = asError(cause)
    }
  }

  function start(appRouter: Router) {
    if (router) return loadWorkspaces()
    ++lifecycle
    router = appRouter
    const unwatch = watch(appRouter.currentRoute, applyRoute)
    const unlisten = watchHistoryNavigation(appRouter)
    stopRoute = () => {
      unwatch()
      unlisten()
    }
    if (typeof window !== 'undefined') window.addEventListener('storage', syncApprovalStorage)
    return loadWorkspaces()
  }

  async function loadWorkspaces() {
    const appRouter = router
    if (!appRouter || catalogPhase.value === 'loading' || catalogPhase.value === 'ready') return
    const run = lifecycle
    catalogPhase.value = 'loading'
    catalogError.value = null
    try {
      const catalog = await api.workspaces()
      if (run !== lifecycle) return
      updateCatalog(catalog)
      const route = appRouter.currentRoute.value
      const failure = await applyRoute(route)
      if (run !== lifecycle) return
      if (failure && appRouter.currentRoute.value === route) throw failure
      catalogPhase.value = 'ready'
    } catch (cause) {
      if (run !== lifecycle) return
      catalogError.value = asError(cause)
      catalogPhase.value = 'error'
    }
  }

  function stop() {
    ++lifecycle
    ++navigation.value
    events?.close()
    events = undefined
    cancelListReads()
    cancelHistoryRead()
    resetThreadMutations()
    stopRoute?.()
    stopRoute = undefined
    pendingUserNavigation = undefined
    if (typeof window !== 'undefined') window.removeEventListener('storage', syncApprovalStorage)
    router = undefined
    activeWorkspaceId.value = ''
    workspaceApprovalModes.clear()
    currentCatalog = undefined
    catalogPhase.value = 'idle'
    catalogError.value = null
    workspaces.value = []
    threads.value = []
    threadsPhase.value = 'idle'
    threadsError.value = null
    listView.value = 'workspace'
    selectedId.value = null
    selected.value = undefined
    history.value = { turns: [], nextCursor: null }
    live.value = emptyLive
    resyncLive = false
    evictedLive = undefined
    drafts.clear()
    acceptedMessages.clear()
    submission.value = undefined
    conversationPhase.value = 'idle'
    conversationError.value = null
    loadingOlder.value = false
    error.value = null
    threadCursor.value = null
    connection.value = 'connecting'
  }

  function loadMore(): Promise<void> | undefined {
    if (loadingMore.value || !threadCursor.value) return
    if (listJob) {
      const { signal } = listReads
      return listJob.then(() => signal.aborted ? undefined : loadMore())
    }
    loadingMore.value = true
    error.value = null
    return readList(true)
  }

  async function rename(title: string) {
    const id = selectedId.value
    if (!id || !title.trim()) return false
    const workspaceId = activeWorkspaceId.value
    const run = lifecycle
    const generation = streamGeneration
    const name = title.trim()
    try {
      const mutation = await api.rename(workspaceId, id, name)
      if (run === lifecycle && workspaceId === activeWorkspaceId.value) {
        if (canApplyMutationResponse(generation)) applyThreadMutation(mutation)
        else {
          void refreshList()
          if (id === selectedId.value) void refreshCurrent()
        }
      }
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
    catalogPhase,
    catalogError,
    loadWorkspaces,
    activeWorkspaceId,
    approvalMode,
    setApprovalMode,
    addWorkspace,
    closeWorkspace,
    moveWorkspace,
    switchWorkspace,
    threads,
    threadsPhase,
    threadsError,
    refreshList,
    showArchived,
    setArchiveView,
    changeThread,
    threadCursor,
    loadingMore,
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
    conversationPhase,
    conversationError,
    refreshCurrent,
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
