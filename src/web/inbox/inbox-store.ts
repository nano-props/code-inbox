import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef, watch } from 'vue'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import type { ApprovalMode, GenerationOptions, LiveThread, Message, MessageReceipt, MessageResult, SendOptions, Thread, ThreadAction, ThreadHistory, ThreadMutation, ThreadEvent, Turn } from '#/shared/threads.ts'
import { activeTurnId, canUseReplayedTurn, hasFinishedTransientTurn } from '#/shared/threads.ts'
import { backendIds, isBackendId } from '#/shared/backends.ts'
import type { BackendAvailability, BackendId, ThreadScope } from '#/shared/backends.ts'
import type { Workspace, WorkspaceCatalog, WorkspaceOrderEdge } from '#/shared/workspaces.ts'
import { attachmentLimitError, attachmentName } from '#/shared/attachments.ts'
import { AppError } from '#/shared/errors.ts'
import { api } from '#/web/api-client.ts'
import { asError, t } from '#/web/i18n/index.ts'
import { threadListForRoute, inboxLocation, showsChat } from '#/web/inbox/inbox-routes.ts'
import type { ThreadList, InboxView } from '#/web/inbox/inbox-routes.ts'
import { readStorage, storageKeys, writeStorage } from '#/web/browser-storage.ts'
import { forgetStoredThread, storedThreadView, storeThreadList, storeSelectedThread } from '#/web/inbox/thread-navigation-storage.ts'
import { mergeLatest } from '#/web/inbox/history-window.ts'
import type { HistoryWindow } from '#/web/inbox/history-window.ts'
import { useWorkspacePreferences } from '#/web/inbox/workspaces/workspace-preferences-store.ts'

export const threadTitleFor = (thread: Thread) => thread.name || thread.preview || t('untitledThread')
const draftKey = (workspaceId: string, backend: BackendId, threadId: string | null) =>
  workspaceId + '/' + backend + '/' + (threadId ?? '')

interface Draft {
  text: string
  files: File[]
  generation?: GenerationOptions
}

interface Submission {
  version: number
  streamGeneration: number
  message: Message
  draft: Draft
  phase: 'sending' | 'checking' | 'unconfirmed' | 'missing' | 'unverifiable'
  accepted?: MessageResult
  draftTurn?: { threadId: string; streamGeneration: number; revision: number; turnId?: string }
}

type ApprovalDecision = {
  threadKey: string
  approvalId: string
  optionId: string
} & ({ phase: 'submitted'; confirmedAt: number } | { phase: 'submitting' | 'unconfirmed' })

interface LoadedThreadList {
  rows: Thread[]
  cursor: string | null
  pageCount: number
  canDelete: boolean
  canList: boolean
}

const listCacheLimit = 12
const listKey = ({ workspaceId, backend }: ThreadScope, list: ThreadList) => workspaceId + '/' + backend + '/' + list

type LoadPhase = 'idle' | 'loading' | 'ready' | 'error'

const emptyDraft: Draft = { text: '', files: [] }
const defaultGeneration: Readonly<GenerationOptions> = {}
const emptyLive: LiveThread = { approvals: [], revision: 0 }
const eventRetryDelay = 3_000
const eventConnectTimeout = 5_000
const eventIdleTimeout = 45_000
const stableEventConnection = 15_000

function newMessageReceipt() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('')
}

const byId = <T extends { id: string }>(entries: T[]) => [
  ...new Map(entries.map((entry) => [entry.id, entry])).values(),
]

const isUserMessage = (message: Message) => message.role === 'user' && Boolean(message.text || message.attachments?.length)

function withHistoryInput(turn: Turn, stored?: Turn) {
  const input = turn.messages.some(isUserMessage) ? undefined : stored?.messages.filter(isUserMessage)
  return input?.length ? { ...turn, messages: [...input, ...turn.messages] } : turn
}

type HistoryPreview = { turn: Turn; tailId: string | null } & (
  { kind: 'evicted' } | { kind: 'completed'; nextTurnId?: string; replayId?: string }
)

export const useInbox = defineStore('inbox', () => {
  const workspaces = ref<Workspace[]>([])
  const activeWorkspaceId = ref('')
  const activeBackend = ref<BackendId>('codex')
  const workspacePreferences = useWorkspacePreferences()
  const backendAvailability = shallowRef<BackendAvailability>()
  const hasActiveBackend = computed(() => Boolean(backendAvailability.value?.[activeBackend.value]))
  const threadScope = computed<ThreadScope>(() => ({ workspaceId: activeWorkspaceId.value, backend: activeBackend.value }))
  const loadedLists = new Map<string, LoadedThreadList>()
  const canArchive = computed(() => hasActiveBackend.value && activeBackend.value === 'codex')
  const canDelete = ref(false)
  const canList = ref(true)
  const approvalMode = computed(() => workspacePreferences.approvalMode(activeWorkspaceId.value))
  let currentCatalog: WorkspaceCatalog | undefined
  let catalogRead: AbortController | undefined
  const catalogPhase = ref<LoadPhase>('idle')
  const catalogError = shallowRef<Error | null>(null)
  const activeWorkspace = computed(() => workspaces.value.find(({ id }) => id === activeWorkspaceId.value))
  const workspace = computed(() => activeWorkspace.value?.path || '')
  let router: Router | undefined
  let stopRoute: (() => void) | undefined
  const threads = ref<Thread[]>([])
  const threadsPhase = ref<LoadPhase>('idle')
  const listFailure = shallowRef<{ error: Error; append: boolean }>()
  const threadsError = computed(() => listFailure.value?.error ?? null)
  const loadingMoreThreads = ref(false)
  const listView = ref<ThreadList>('active')
  const showArchived = computed(() => listView.value === 'archived')
  const threadCursor = ref<string | null>(null)
  const selectedThreadId = ref<string | null>(null)
  const selectedThread = ref<Thread>()
  const history = shallowRef<HistoryWindow>({ turns: [], nextCursor: null })
  const turns = computed(() => history.value.turns)
  const turnCursor = computed(() => history.value.nextCursor)
  const live = ref<LiveThread>(emptyLive)
  const approvalDecisions = shallowReactive(new Map<string, ApprovalDecision>())
  const drafts = shallowReactive(new Map<string, Draft>())
  const currentDraftKey = computed(() => draftKey(activeWorkspaceId.value, activeBackend.value, selectedThreadId.value))
  const currentDraft = computed(() => drafts.get(currentDraftKey.value) ?? emptyDraft)
  const draft = computed({
    get: () => currentDraft.value.text,
    set: (text: string) => {
      if (!draftSending.value) saveDraft(currentDraftKey.value, { ...currentDraft.value, text })
    },
  })
  const draftFiles = computed(() => currentDraft.value.files)
  const submissions = shallowReactive(new Map<string, Submission>())
  const submission = computed(() => submissions.get(currentDraftKey.value))
  const acceptedMessages = shallowReactive(new Map<string, { message: Message; turnId: string; untilHistory: boolean }>())
  const deliveryPhase = computed(() => submission.value?.phase)
  const draftSending = computed(() => deliveryPhase.value === 'sending' || deliveryPhase.value === 'checking')
  const canCheckDelivery = computed(() => connection.value === 'online' && !showArchived.value
    && Boolean(submission.value && !draftSending.value))
  const draftGeneration = computed({
    get: () => (deliveryPhase.value === 'sending' ? submission.value?.draft.generation : currentDraft.value.generation) ?? defaultGeneration,
    set: (generation: GenerationOptions) => {
      if (draftSending.value || active.value || loadingThreadHistory.value) return
      saveDraft(currentDraftKey.value, { ...currentDraft.value, generation })
    },
  })
  const navigation = ref(0)
  const connection = ref<'connecting' | 'reconnecting' | 'online' | 'offline'>('connecting')
  const awaitingLiveSync = ref<'initial' | 'recovery'>()
  const threadSync = computed(() => connection.value === 'online' ? awaitingLiveSync.value : undefined)
  const error = ref<Error | null>(null)
  const threadHistoryPhase = ref<LoadPhase>('idle')
  const threadHistoryError = shallowRef<Error | null>(null)
  const loadingThreadHistory = computed(() => threadHistoryPhase.value === 'loading')
  const loadingEarlierTurns = ref(false)
  let closeActiveEventStream: (() => void) | undefined
  let eventRetry: ReturnType<typeof setTimeout> | undefined
  let eventCatalogRead: AbortController | undefined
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
  const historyPreview = shallowRef<HistoryPreview>()
  const pendingHistoryTurn = computed(() => historyPreview.value?.kind === 'evicted' ? historyPreview.value.turn : undefined)

  const stopTarget = computed(() => {
    const threadId = selectedThreadId.value
    if (threadId) {
      const turnId = activeTurnId(live.value)
      if (turnId) return { threadId, turnId }
    } else {
      const turn = submission.value?.draftTurn
      if (turn?.turnId) return { threadId: turn.threadId, turnId: turn.turnId }
    }
  })
  const active = computed(() => Boolean(stopTarget.value))
  const canKeepDraft = computed(() => !showArchived.value && !active.value
    && (deliveryPhase.value === 'missing' || deliveryPhase.value === 'unverifiable'))
  const canResend = computed(() => canKeepDraft.value && canCheckDelivery.value && !awaitingLiveSync.value && !pendingHistoryTurn.value)
  const canSend = computed(() => Boolean(
    connection.value === 'online' && activeWorkspaceId.value && hasActiveBackend.value && !showArchived.value
    && !submission.value && !active.value && !awaitingLiveSync.value && !pendingHistoryTurn.value
    && (!selectedThreadId.value || threadHistoryPhase.value === 'ready')
    && (draft.value.trim() || draftFiles.value.length),
  ))
  const allTurns = computed(() => {
    const turn = live.value.turn ?? pendingHistoryTurn.value
    // A historical in-progress row can outlive the app-server process that ran it.
    const historyTurns = turns.value.map((entry) => entry.status === 'inProgress' && entry.id !== turn?.id
      ? { ...entry, status: 'recorded' as const }
      : entry)
    const preview = historyPreview.value
    if (preview?.kind === 'completed') {
      const index = turns.value.findIndex(({ id }) => id === preview.turn.id || id === preview.replayId)
      const stored = turns.value[index]
      if (stored && (stored.id === preview.replayId || stored.status === 'inProgress')) {
        historyTurns[index] = withHistoryInput(preview.turn, stored)
      }
      if (!stored) {
        // A different history window does not establish where this reply belongs.
        const next = turns.value.findIndex(({ id }) => id === preview.nextTurnId)
        const tailId = turns.value.at(-1)?.id ?? null
        if (next !== -1) historyTurns.splice(next, 0, preview.turn)
        else if (preview.tailId === tailId || (preview.nextTurnId && preview.nextTurnId === live.value.turn?.id)) {
          historyTurns.push(preview.turn)
        }
      }
    }
    if (!turn) return historyTurns
    const stored = turns.value.find((entry) => entry.id === turn.id)
    if (stored && stored.status !== 'inProgress') return historyTurns
    const visible = !live.value.turn && turn.status === 'inProgress' ? { ...turn, status: 'recorded' as const } : turn
    return byId([...historyTurns, withHistoryInput(visible, stored)])
  })
  // The stream can deliver a turn before the first page of history.
  const transcriptTurns = computed(() => selectedThreadId.value && threadHistoryPhase.value !== 'ready' ? [] : allTurns.value)
  const acceptedMessage = computed(() => acceptedMessages.get(currentDraftKey.value))
  const acceptedTurn = computed(() => transcriptTurns.value.find((turn) => turn.id === acceptedMessage.value?.turnId))
  const inputResolved = computed(() => (acceptedMessage.value?.untilHistory && threadHistoryPhase.value === 'ready')
    || acceptedTurn.value?.messages.some(isUserMessage)
    || turns.value.some((turn) => turn.id === acceptedMessage.value?.turnId && turn.status !== 'inProgress'))
  watch([acceptedMessage, inputResolved], ([, resolved]) => {
    if (resolved) acceptedMessages.delete(currentDraftKey.value)
  })
  const outgoingMessage = computed(() => {
    const attempt = submission.value
    if (attempt?.phase === 'sending' && (selectedThreadId.value || attempt.version === navigation.value || router?.currentRoute.value.name === 'draft')) {
      if (!attempt.accepted || !selectedThreadId.value) {
        const observed = live.value.turnReceiptId === attempt.message.id ? live.value.turn : undefined
        const turn = observed && transcriptTurns.value.find((turn) => turn.id === observed.id)
        if (turn?.messages.some(isUserMessage)) return
        return { message: attempt.message, turnId: turn?.id, sending: !attempt.accepted && !observed }
      }
    }
    const accepted = acceptedMessage.value
    if (accepted && !inputResolved.value) {
      return { message: accepted.message, turnId: acceptedTurn.value?.id, sending: false }
    }
  })
  const sentMessageTexts = computed<readonly string[]>(() => {
    const entries: string[] = []
    const outgoing = outgoingMessage.value
    const accepted = outgoing && !outgoing.sending && outgoing.message.text.trim() ? outgoing : undefined
    for (const turn of transcriptTurns.value) {
      if (accepted?.turnId === turn.id) entries.push(accepted.message.text)
      for (const message of turn.messages) {
        if (message.role === 'user' && message.text.trim()) entries.push(message.text)
      }
    }
    if (accepted && !accepted.turnId) entries.push(accepted.message.text)
    return entries
  })
  const threadTitle = computed(() => (
    selectedThread.value ? threadTitleFor(selectedThread.value) : t(showArchived.value ? 'archivedThreads' : 'newThread')
  ))

  function saveDraft(key: string, value: Draft) {
    if (value.text || value.files.length || value.generation?.model || value.generation?.effort) drafts.set(key, value)
    else drafts.delete(key)
  }

  function updateDraftTurn(threadId: string, state: LiveThread) {
    const key = draftKey(activeWorkspaceId.value, activeBackend.value, null)
    const attempt = submissions.get(key)
    if (!attempt || attempt.accepted) return

    const previous = attempt.draftTurn
    const sameThread = previous?.threadId === threadId
    if (sameThread && previous.streamGeneration === streamGeneration && state.revision < previous.revision) return
    const receiptId = state.pendingTurn ? state.pendingTurn.receiptId : state.turnReceiptId
    const matchesReceipt = receiptId === attempt.message.id
    if (!sameThread && !matchesReceipt) return

    const turnId = matchesReceipt ? activeTurnId(state) : undefined
    submissions.set(key, { ...attempt, draftTurn: { threadId, streamGeneration, revision: state.revision, turnId } })
  }

  function acceptLive(
    threadId: string, state: LiveThread, source: 'event' | 'history' | 'receipt',
    tailId = turns.value.at(-1)?.id ?? null, matchingReceiptId?: string,
  ) {
    if (threadId !== selectedThreadId.value) {
      updateDraftTurn(threadId, state)
      return false
    }
    const current = live.value
    if (state.revision < current.revision && !(source !== 'receipt' && awaitingLiveSync.value)) {
      // History can resolve the display fallback without rolling back the runtime revision.
      const waiting = pendingHistoryTurn.value
      if (source !== 'history' || !waiting) return false
      if ((state.turn || state.pendingTurn) && !turns.value.some(({ id, status }) => id === waiting.id && status !== 'inProgress')) return false
      state = current
    }
    if (current.storedTurnId && state.turn?.id === current.storedTurnId) return false
    const matchesSubmission = matchingReceiptId !== undefined && state.turnReceiptId === matchingReceiptId
    if (source === 'history' && state.turn?.unlinkedPreview && state.turn.id !== current.turn?.id && !matchesSubmission) {
      // Opening the thread again uses the agent's history without restoring an old preview.
      state = { ...state, turn: undefined, turnIsTransient: undefined, turnReceiptId: undefined }
    }
    updateDraftTurn(threadId, state)

    const previous = current.turn ?? pendingHistoryTurn.value
    if (source === 'event' && !state.turn && !state.pendingTurn) {
      if (current.turn) historyPreview.value = { kind: 'evicted', turn: current.turn, tailId }
    } else if (previous?.unlinkedPreview && previous.id !== state.turn?.id) {
      historyPreview.value = undefined
    } else if (previous && previous.status !== 'inProgress' && previous.id !== state.turn?.id && previous.id !== state.storedTurnId) {
      const stored = turns.value.find(({ id }) => id === previous.id)
      historyPreview.value = !stored || stored.status === 'inProgress'
        ? {
            kind: 'completed', turn: withHistoryInput(previous, stored), nextTurnId: state.turn?.id,
            tailId: historyPreview.value?.kind === 'evicted' ? historyPreview.value.tailId : tailId,
          }
        : undefined
    } else if (pendingHistoryTurn.value) {
      historyPreview.value = undefined
    }
    const turn = state.turn
    const stored = turn && turns.value.some((entry) => entry.id === turn.id && entry.status !== 'inProgress')
    live.value = stored ? { ...state, turn: undefined, turnIsTransient: undefined, storedTurnId: turn.id } : state
    for (const [key, decision] of approvalDecisions) {
      if (decision.threadKey === currentDraftKey.value && !state.approvals.some(({ id }) => id === decision.approvalId)) {
        approvalDecisions.delete(key)
      }
    }
    if (source !== 'receipt') awaitingLiveSync.value = undefined
    return true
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
    const scope = threadScope.value
    const { workspaceId, backend } = scope
    if (!workspaceId || !backendAvailability.value?.[backend]) return
    if (listJob) {
      pendingListRefresh = true
      return listJob
    }

    const { signal } = listReads
    const list = listView.value
    const archived = list === 'archived'
    const revisionAtStart = metadataRevision
    if (threadsPhase.value !== 'ready') threadsPhase.value = 'loading'
    listFailure.value = undefined
    listJob = (async () => {
      try {
        let cursor = append ? threadCursor.value : null
        const pageLimit = append ? 1 : pageCount
        const entries: Thread[] = []
        let pages = 0
        do {
          const page = await api.listThreads(scope, cursor ?? undefined, archived, signal)
          if (signal.aborted) return
          canDelete.value = backend === 'codex' || page.canDelete === true
          canList.value = page.canList !== false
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
        const key = listKey(scope, list)
        loadedLists.delete(key)
        loadedLists.set(key, { rows: threads.value, cursor, pageCount, canDelete: canDelete.value, canList: canList.value })
        const oldest = loadedLists.keys().next()
        if (loadedLists.size > listCacheLimit && !oldest.done) loadedLists.delete(oldest.value)
      } catch (cause) {
        if (signal.aborted) return
        pendingListRefresh = false
        if (threadsPhase.value === 'loading') threadsPhase.value = 'error'
        listFailure.value = { error: asError(cause), append }
      }
    })().finally(() => {
      if (signal.aborted) return
      listJob = undefined
      loadingMoreThreads.value = false
      if (!pendingListRefresh) return
      pendingListRefresh = false
      return refreshThreadList()
    })
    return listJob
  }

  function refreshThreadList() {
    return readList()
  }

  function retryThreadList() {
    const failure = listFailure.value
    if (!failure) return
    return failure.append ? loadMoreThreads() : refreshThreadList()
  }

  function selectThread(id: string | null) {
    const attempt = submissions.get(draftKey(activeWorkspaceId.value, activeBackend.value, null))
    const seed = id && !showArchived.value && attempt?.version === navigation.value && attempt.accepted?.thread.id === id
      ? attempt.accepted
      : undefined
    const draftTurn = attempt?.draftTurn
    const newerSnapshot = draftTurn?.threadId === id && draftTurn.streamGeneration === streamGeneration &&
      seed && draftTurn.revision > seed.live.revision
    const seedLive = attempt?.streamGeneration === streamGeneration && !newerSnapshot ? seed?.live : undefined
    ++navigation.value
    cancelHistoryRead()
    selectedThreadId.value = id
    selectedThread.value = seed?.thread ?? threads.value.find((thread) => thread.id === id)
    if (selectedThread.value) storeSelectedThread(activeWorkspaceId.value, activeBackend.value, listView.value, selectedThread.value.id)
    live.value = seedLive ?? emptyLive
    awaitingLiveSync.value = undefined
    historyPreview.value = undefined
    history.value = { turns: [], nextCursor: null }
    error.value = null
    threadHistoryError.value = null
    threadHistoryPhase.value = seedLive ? 'ready' : id ? 'loading' : 'idle'
    loadingEarlierTurns.value = false
    if (id) void refreshThreadHistory()
  }

  function goTo(
    workspaceId: string,
    view: InboxView,
    { replace = false, reportError = true, backend = activeBackend.value }: { replace?: boolean; reportError?: boolean; backend?: BackendId } = {},
  ) {
    if (!router) return
    const destination = inboxLocation(workspaceId, backend, view)
    const run = lifecycle
    const result = replace ? router.replace(destination) : router.push(destination)
    return result.catch((cause) => {
      const failure = asError(cause)
      if (reportError && run === lifecycle) error.value = failure
      return failure
    })
  }

  function openThread(threadId: string) {
    if (activeWorkspaceId.value) return goTo(activeWorkspaceId.value, { threadId, list: listView.value })
  }

  function openDraft() {
    if (activeWorkspaceId.value && hasActiveBackend.value) return goTo(activeWorkspaceId.value, 'draft')
  }

  async function showThreadList({ forgetThread = false } = {}) {
    const appRouter = router
    if (!appRouter) return
    const route = appRouter.currentRoute.value
    const { workspaceId, backend, threadId } = route.params
    if (!showsChat(route) || typeof workspaceId !== 'string' || !isBackendId(backend)) return

    const list = threadListForRoute(route)
    const run = lifecycle
    const failure = await goTo(workspaceId, list, { backend })
    if (failure || run !== lifecycle || !forgetThread || typeof threadId !== 'string') return failure

    const current = appRouter.currentRoute.value
    if (current.fullPath !== appRouter.resolve(inboxLocation(workspaceId, backend, list)).fullPath) return
    forgetStoredThread(workspaceId, backend, threadId, list)
  }

  function setArchiveView(archived: boolean) {
    if (activeWorkspaceId.value) return goTo(activeWorkspaceId.value, archived ? 'archived' : 'active')
  }

  function availableBackend(workspaceId: string, preferred = workspacePreferences.preferredBackend(workspaceId)) {
    return preferred && backendAvailability.value?.[preferred] ? preferred : backendIds.find((id) => backendAvailability.value?.[id])
  }

  function workspaceAgent(id: string) {
    return id === activeWorkspaceId.value && hasActiveBackend.value ? activeBackend.value : availableBackend(id)
  }

  function applyRoute(route: RouteLocationNormalizedLoaded, previousRoute?: RouteLocationNormalizedLoaded) {
    if (!currentCatalog) return
    const { defaultId } = currentCatalog
    const requested = typeof route.params.workspaceId === 'string' ? route.params.workspaceId : readStorage(storageKeys.activeWorkspace)
    const thread = typeof route.params.threadId === 'string' ? route.params.threadId : null
    const workspace = workspaces.value.find((entry) => entry.id === requested)
    const workspaceId = workspace?.id ?? defaultId
    const requestedBackend = route.params.backend
    const preferred = isBackendId(requestedBackend) && backendAvailability.value?.[requestedBackend] ? requestedBackend : undefined
    const backend = availableBackend(workspaceId ?? '', preferred)
    if (!workspaceId || !backend) {
      listView.value = 'active'
      if (activeWorkspaceId.value !== (workspaceId ?? '') || threadsPhase.value !== 'idle') {
        activateScope(workspaceId ?? '', 'codex', null)
      }
      if (route.name !== 'home') return goTo('', 'active', { replace: true })
      return
    }
    if (!workspace || requestedBackend !== backend) {
      return goTo(workspaceId, storedThreadView(workspaceId, backend), { replace: true, backend })
    }
    const list = threadListForRoute(route)
    if (list === 'archived' && backend !== 'codex') {
      return goTo(workspaceId, 'active', { replace: true, backend })
    }
    storeThreadList(workspaceId, backend, list, thread)
    const listChanged = list !== listView.value
    listView.value = list
    if (workspaceId !== activeWorkspaceId.value || backend !== activeBackend.value || threadsPhase.value === 'idle') {
      activateScope(workspaceId, backend, thread)
    } else {
      if (listChanged) resetList()
      const draftViewChanged = previousRoute && (route.name === 'draft') !== (previousRoute.name === 'draft')
      if (listChanged || thread !== selectedThreadId.value || (!thread && draftViewChanged)) selectThread(thread)
    }
  }

  function cancelListReads() {
    listReads.abort()
    listReads = new AbortController()
    listJob = undefined
    pendingListRefresh = false
    loadingMoreThreads.value = false
  }

  function resetList() {
    cancelListReads()
    const cached = hasActiveBackend.value ? loadedLists.get(listKey(threadScope.value, listView.value)) : undefined
    pageCount = cached?.pageCount ?? 1
    threads.value = cached?.rows ?? []
    threadCursor.value = cached?.cursor ?? null
    canDelete.value = canArchive.value || Boolean(cached?.canDelete)
    canList.value = cached?.canList ?? true
    threadsPhase.value = !hasActiveBackend.value || !activeWorkspaceId.value ? 'idle' : cached ? 'ready' : 'loading'
    listFailure.value = undefined
    void refreshThreadList()
  }

  function reportBlockedApprovalMode(id: string) {
    if (id === activeWorkspaceId.value && activeBackend.value === 'codex') error.value = new AppError('approvalModeChanged')
  }

  function syncApprovalStorage(event: StorageEvent) {
    workspacePreferences.syncApprovalStorage(event, reportBlockedApprovalMode)
  }

  function activateScope(id: string, backend: BackendId, thread: string | null) {
    if (id) workspacePreferences.syncApprovalMode(id, reportBlockedApprovalMode)
    activeWorkspaceId.value = id
    activeBackend.value = backend
    writeStorage(storageKeys.activeWorkspace, id || null)
    ++streamGeneration
    resetThreadMutations()
    disconnectEvents()
    connection.value = 'connecting'
    if (id && hasActiveBackend.value) openEventStream(threadScope.value, 'connecting')
    resetList()
    selectThread(thread)
  }

  function switchWorkspace(id: string) {
    if (!router || !workspaces.value.some((entry) => entry.id === id)) return
    // A duplicate navigation cancels an earlier workspace switch that has yet to commit.
    const route = router.currentRoute.value
    if (route.params.workspaceId === id) return router.push(route.fullPath)
    return openWorkspace(id)
  }

  function openWorkspace(id: string, replace = false) {
    const backend = availableBackend(id)
    if (id && backend) return goTo(id, storedThreadView(id, backend), { replace, backend })
    if (id) activateScope(id, 'codex', null)
    return goTo('', 'active', { replace })
  }

  function setWorkspaceAgent(workspaceId: string, backend: BackendId) {
    if (!router || !backendAvailability.value?.[backend] || !workspaces.value.some(({ id }) => id === workspaceId)) return
    workspacePreferences.setPreferredBackend(workspaceId, backend)
    if (workspaceId !== activeWorkspaceId.value) return
    const route = router.currentRoute.value
    if (route.params.backend === backend) return router.push(route.fullPath)
    return goTo(workspaceId, storedThreadView(workspaceId, backend), { backend })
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
    for (const entries of [drafts, acceptedMessages, loadedLists, submissions]) {
      for (const key of entries.keys()) {
        if (!open.has(key.slice(0, key.indexOf('/')))) entries.delete(key)
      }
    }
    for (const { id } of previousWorkspaces) {
      if (open.has(id)) continue
      workspacePreferences.forget(id)
      for (const backend of backendIds) {
        writeStorage(storageKeys.threadNavigation(id, backend), null)
      }
      writeStorage(storageKeys.workspaceFileTree(id), null)
    }
    for (const { id } of catalog.workspaces) {
      workspacePreferences.initializeApprovalMode(id)
    }
  }

  function setApprovalMode(mode: ApprovalMode) {
    const id = activeWorkspaceId.value
    if (!id || active.value || draftSending.value || loadingThreadHistory.value) return
    const written = workspacePreferences.setApprovalMode(id, mode)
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
    void openWorkspace(nextId, true)
  }

  async function moveWorkspace(id: string, edge: WorkspaceOrderEdge) {
    const run = lifecycle
    const catalog = await api.moveWorkspace(id, edge)
    if (run === lifecycle) updateCatalog(catalog)
  }

  async function loadEarlierTurns() {
    const id = selectedThreadId.value
    const cursor = turnCursor.value
    if (!id || !cursor || loadingEarlierTurns.value) return
    const version = navigation.value
    loadingEarlierTurns.value = true
    try {
      const earlier = await api.getThreadHistory(threadScope.value, id, cursor)
      if (version !== navigation.value || cursor !== turnCursor.value) return
      history.value = {
        turns: byId([...earlier.turns.toReversed(), ...turns.value]),
        nextCursor: earlier.nextCursor,
      }
      reconcileHistoryPreview(earlier.replays)
    } catch (cause) {
      if (version === navigation.value) error.value = asError(cause)
    } finally {
      if (version === navigation.value) loadingEarlierTurns.value = false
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

  function sendMessage() {
    if (canSend.value) return postDraft(currentDraft.value, newMessageReceipt())
  }

  function sendOriginalAgain() {
    const attempt = submission.value
    if (canResend.value && attempt) {
      return postDraft(attempt.draft, attempt.phase === 'missing' ? attempt.message.id : newMessageReceipt())
    }
  }

  function keepDraft() {
    if (canKeepDraft.value) submissions.delete(currentDraftKey.value)
  }

  function postDraft(original: Draft, receiptId: string) {
    const key = currentDraftKey.value
    const scope = threadScope.value
    const threadId = selectedThreadId.value
    const text = original.text.trim()
    const mode = scope.backend === 'codex'
      ? workspacePreferences.syncApprovalMode(scope.workspaceId, reportBlockedApprovalMode) : 'on-request'
    const options: SendOptions = {
      ...original.generation,
      approvalPolicy: mode === 'full-access' ? 'never' : mode,
      ...(mode === 'full-access' && { sandbox: 'danger-full-access' }),
    }
    const attempt: Submission = {
      version: navigation.value, streamGeneration,
      message: { id: receiptId, role: 'user', text, attachments: original.files.map((file) => attachmentName(file.name)) },
      draft: original,
      phase: 'sending',
    }
    if (drafts.get(key) === original) drafts.delete(key)
    return trackDelivery(key, scope, threadId, attempt,
      () => api.sendMessage(scope, text, threadId ?? undefined, original.files, options, receiptId))
  }

  function checkDelivery() {
    if (canCheckDelivery.value) return checkReceipt(threadScope.value, selectedThreadId.value, navigation.value)
  }

  function checkReceipt(scope: ThreadScope, threadId: string | null, version = threadId ? navigation.value : undefined) {
    const key = draftKey(scope.workspaceId, scope.backend, threadId)
    const previous = submissions.get(key)
    if (!previous || previous.phase === 'sending' || previous.phase === 'checking') return
    // A background draft lookup belongs to the navigation that started the send.
    const attempt: Submission = { ...previous, phase: 'checking', version: version ?? previous.version, streamGeneration }
    return trackDelivery(key, scope, threadId, attempt, () => api.messageReceipt(scope, attempt.message.id))
  }

  async function trackDelivery(
    key: string, scope: ThreadScope, threadId: string | null, attempt: Submission, request: () => Promise<MessageReceipt>,
  ) {
    const run = lifecycle
    const { workspaceId, backend } = scope
    const current = () => {
      const record = submissions.get(key)
      if (run === lifecycle && record?.message.id === attempt.message.id) return record
    }
    submissions.set(key, attempt)
    if (key === currentDraftKey.value) error.value = null
    try {
      const result = await request()
      const record = current()
      if (!record) return
      const currentScope = workspaceId === activeWorkspaceId.value && backend === activeBackend.value
      const applyReceiptLive = (id: string, snapshot: LiveThread) => {
        if (currentScope && attempt.streamGeneration === streamGeneration &&
          (id !== selectedThreadId.value || attempt.version === navigation.value)) {
          acceptLive(id, snapshot, 'receipt')
        }
      }
      if ('status' in result) {
        submissions.set(key, { ...record, phase: 'unconfirmed' })
        if (result.snapshot) applyReceiptLive(result.snapshot.threadId, result.snapshot.live)
        return
      }

      if (drafts.get(key) === attempt.draft) drafts.delete(key)
      const needsCodexFallback = backend === 'codex' && (result.live.turn?.id !== result.turnId || !result.live.turn.messages.some(isUserMessage))
      const waitingForHistory = currentScope && selectedThreadId.value === result.thread.id && threadHistoryPhase.value !== 'ready'
      if (needsCodexFallback || waitingForHistory) {
        // ACP history can replay the prompt under a different turn ID.
        acceptedMessages.set(draftKey(workspaceId, backend, result.thread.id), {
          message: attempt.message, turnId: result.turnId, untilHistory: backend !== 'codex',
        })
      }
      applyReceiptLive(result.thread.id, result.live)
      submissions.set(key, { ...(current() ?? record), accepted: result })
      let refreshList = currentScope && connection.value !== 'online'
      if (!threadId && currentScope && !showArchived.value && !threads.value.some((thread) => thread.id === result.thread.id)) {
        if (listJob) {
          cancelListReads()
          refreshList = true
        }
        threads.value = [withThreadName(result.thread, 0), ...threads.value]
      }
      if (refreshList) void refreshThreadList()
      if (key === currentDraftKey.value && attempt.version === navigation.value) {
        if (!threadId) {
          await goTo(workspaceId, { threadId: result.thread.id, list: 'active' }, { replace: true, backend })
        } else {
          if (selectedThread.value) {
            selectedThread.value = {
              ...selectedThread.value,
              model: result.thread.model, modelProvider: result.thread.modelProvider, reasoningEffort: result.thread.reasoningEffort,
            }
          }
          void refreshThreadHistory()
        }
      }
    } catch (cause) {
      const record = current()
      if (!record) return
      if (attempt.phase === 'sending' && !drafts.has(key)) saveDraft(key, attempt.draft)
      const failure = asError(cause)
      if (failure instanceof AppError && failure.code === 'messageDeliveryUnknown') {
        submissions.set(key, { ...record, phase: 'unconfirmed' })
      } else if (failure instanceof AppError && ['messageReceiptMissing', 'messageReceiptUnverifiable'].includes(failure.code)) {
        const phase = failure.code === 'messageReceiptMissing' ? 'missing' : 'unverifiable'
        const draftTurn = record.draftTurn?.streamGeneration === attempt.streamGeneration ? record.draftTurn : undefined
        submissions.set(key, { ...record, phase, draftTurn })
      } else if (key === currentDraftKey.value) {
        error.value = failure
      }
    } finally {
      const record = current()
      if (record?.phase === attempt.phase) {
        submissions.delete(key)
      } else if (record?.phase === 'unconfirmed' && attempt.streamGeneration !== streamGeneration &&
        workspaceId === activeWorkspaceId.value && backend === activeBackend.value && connection.value === 'online') {
        void checkReceipt(scope, threadId)
      }
    }
  }

  function cancelHistoryRead() {
    historyRead?.abort()
    historyRead = undefined
  }

  function reconcileHistoryPreview(replays?: ThreadHistory['replays']) {
    const preview = historyPreview.value
    if (preview?.kind !== 'completed') return
    const replay = replays?.find(({ turnId }) => turnId === preview.turn.id)
    if (replay) {
      const stored = turns.value.find(({ id }) => id === replay.rowId)
      historyPreview.value = replay.complete && stored && canUseReplayedTurn(preview.turn, stored)
        ? undefined : { ...preview, replayId: replay.rowId }
    } else if (turns.value.some(({ id, status }) => id === preview.turn.id && status !== 'inProgress')) {
      historyPreview.value = undefined
    } else if (preview.replayId) {
      // ACP can keep the same replay ID when more of the answer becomes available.
      const stored = turns.value.find(({ id }) => id === preview.replayId)
      if (stored && canUseReplayedTurn(preview.turn, stored)) historyPreview.value = undefined
    }
  }

  async function refreshThreadHistory() {
    const id = selectedThreadId.value
    if (!id) return
    const scope = threadScope.value
    const { workspaceId, backend } = scope
    historyRead?.abort()
    const read = new AbortController()
    historyRead = read
    const { signal } = read
    const revision = live.value.revision
    const replayingTurnId = hasFinishedTransientTurn(live.value) ? live.value.turn?.id : undefined
    const submitting = submission.value
    const receiptAtStart = submitting?.version === navigation.value ? submitting.message.id : undefined
    const metadataAtStart = metadataRevision
    if (threadHistoryPhase.value === 'error') threadHistoryPhase.value = 'loading'
    threadHistoryError.value = null
    try {
      const result = await api.getThreadHistory(scope, id, undefined, signal)
      if (signal.aborted) return
      const placement = threadPlacements.get(id)
      const action = placement && placement.revision > metadataAtStart ? placement.action : undefined
      if (action === 'delete') return
      const archived = action ? action === 'archive' : result.archived
      if (archived !== showArchived.value) {
        forgetStoredThread(workspaceId, backend, id, listView.value)
        const failure = await goTo(workspaceId, listView.value, {
          replace: true, reportError: false,
        })
        if (!signal.aborted && failure) throw failure
        return
      }
      if (!selectedThread.value) storeSelectedThread(workspaceId, backend, listView.value, id)
      const snapshot = result.live
      const tailId = turns.value.at(-1)?.id ?? null
      history.value = mergeLatest(
        history.value,
        { turns: result.turns.toReversed(), nextCursor: result.nextCursor },
        !awaitingLiveSync.value && !pendingHistoryTurn.value
          && (live.value.revision > revision || live.value.revision > snapshot.revision),
      )
      selectedThread.value = withThreadName(result.thread, metadataAtStart)
      // The send may have settled while this read was in flight.
      const currentSubmission = submission.value
      const receiptId = !currentSubmission ? receiptAtStart
        : currentSubmission.version === navigation.value ? currentSubmission.message.id : undefined
      const accepted = acceptedMessage.value
      const acceptedReceiptId = accepted && accepted.turnId === snapshot.turn?.id ? accepted.message.id : undefined
      acceptLive(id, snapshot, 'history', tailId, receiptId ?? acceptedReceiptId)
      reconcileHistoryPreview(result.replays)
      threadHistoryPhase.value = 'ready'
      if (hasFinishedTransientTurn(live.value) && live.value.turn?.id !== replayingTurnId
        && live.value.revision === snapshot.revision) void refreshThreadHistory()
    } catch (cause) {
      if (signal.aborted) return
      if (hasFinishedTransientTurn(live.value)) {
        threadHistoryError.value = asError(cause)
        return
      }
      if (cause instanceof AppError && (cause.code === 'wrongWorkspace' || cause.code === 'threadNotFound')
        && forgetStoredThread(workspaceId, backend, id, listView.value)) {
        const failure = await goTo(workspaceId, listView.value, { replace: true, reportError: false })
        if (signal.aborted || !failure) return
      }
      if (loadingThreadHistory.value) {
        threadHistoryPhase.value = 'error'
        threadHistoryError.value = asError(cause)
      } else if (pendingHistoryTurn.value || awaitingLiveSync.value) {
        threadHistoryError.value = asError(cause)
      } else {
        error.value = asError(cause)
      }
    }
  }

  function applyLiveSnapshot(threadId: string, snapshot: LiveThread) {
    const { turn: previous, storedTurnId } = live.value
    if (!acceptLive(threadId, snapshot, 'event')) return

    if (!pendingHistoryTurn.value && !loadingThreadHistory.value && threadHistoryPhase.value === 'ready') threadHistoryError.value = null
    const finished = snapshot.turn && snapshot.turn.status !== 'inProgress'
      && (previous?.id !== snapshot.turn.id || previous.status === 'inProgress')
    const changedTurn = previous && previous.id !== snapshot.turn?.id
    const needsHistory = !snapshot.turn && !snapshot.pendingTurn
      && (!snapshot.storedTurnId || snapshot.storedTurnId !== storedTurnId)
    if (finished || changedTurn || needsHistory) {
      void refreshThreadHistory()
    }
  }

  function cancelEventCatalogRead() {
    eventCatalogRead?.abort()
    eventCatalogRead = undefined
  }

  function disconnectEvents() {
    clearTimeout(eventRetry)
    eventRetry = undefined
    cancelEventCatalogRead()
    closeActiveEventStream?.()
  }

  function reconnectEvents() {
    if (connection.value !== 'offline' || !activeWorkspaceId.value || !hasActiveBackend.value) return
    openEventStream(threadScope.value, 'reconnecting')
  }

  function openEventStream(scope: ThreadScope, phase: 'connecting' | 'reconnecting') {
    clearTimeout(eventRetry)
    eventRetry = undefined
    connection.value = phase
    const stream = api.subscribeToThreadEvents(scope)
    let eventDeadline = setTimeout(fail, eventConnectTimeout)
    let openedAt: number | undefined

    function markEventActivity() {
      if (closeActiveEventStream !== close) return
      clearTimeout(eventDeadline)
      eventDeadline = setTimeout(fail, eventIdleTimeout)
    }

    function close() {
      closeActiveEventStream = undefined
      clearTimeout(eventDeadline)
      stream.close()
    }

    function fail() {
      if (closeActiveEventStream !== close) return
      close()
      connection.value = 'offline'
      // A connection that stayed up earns another recovery attempt.
      if (phase === 'connecting' || (openedAt !== undefined && Date.now() - openedAt >= stableEventConnection)) {
        eventRetry = setTimeout(() => openEventStream(scope, 'reconnecting'), eventRetryDelay)
      }
      checkEventWorkspace(scope.workspaceId)
    }

    closeActiveEventStream = close
    stream.onopen = () => {
      if (closeActiveEventStream !== close) return
      markEventActivity()
      openedAt = Date.now()
      cancelEventCatalogRead()
      ++streamGeneration
      awaitingLiveSync.value = selectedThreadId.value ? (phase === 'reconnecting' ? 'recovery' : 'initial') : undefined
      resetThreadMutations()
      connection.value = 'online'
      // HTTP may have reached an earlier server before this subscription opened.
      cancelListReads()
      void refreshThreadList()
      void refreshThreadHistory()
      void checkReceipt(scope, null)
      if (selectedThreadId.value) void checkReceipt(scope, selectedThreadId.value)
    }
    stream.onerror = fail
    stream.addEventListener('heartbeat', markEventActivity)
    stream.onmessage = (event) => {
      if (closeActiveEventStream !== close) return
      markEventActivity()
      const update = JSON.parse(event.data) as ThreadEvent
      switch (update.type) {
        case 'live':
          applyLiveSnapshot(update.threadId, update.live)
          break
        case 'threadListInvalidated':
          if (!showArchived.value) void refreshThreadList()
          break
        case 'threadRenamed':
        case 'threadPlacementChanged':
          applyThreadMutation(update)
          break
      }
    }
  }

  function checkEventWorkspace(workspaceId: string) {
    if (eventCatalogRead) return
    const read = new AbortController()
    eventCatalogRead = read
    const previousCatalog = currentCatalog
    void api.workspaces(read.signal).then(
      (catalog) => {
        if (read.signal.aborted || currentCatalog !== previousCatalog) return
        if (catalog.workspaces.some((workspace) => workspace.id === workspaceId)) return
        updateCatalog(catalog)
        if (router) applyRoute(router.currentRoute.value)
      },
      () => {},
    ).finally(() => {
      if (eventCatalogRead === read) eventCatalogRead = undefined
    })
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
      if (selectedThread.value?.id === threadId) selectedThread.value = withThreadName(selectedThread.value, 0)
      return
    }

    if ((threadPlacements.get(threadId)?.revision ?? 0) >= revision) return
    threadPlacements.set(threadId, mutation)
    clearMovedThread(activeWorkspaceId.value, activeBackend.value, threadId, mutation.action)
    const entersList = mutation.action === (showArchived.value ? 'archive' : 'unarchive')
    if (!entersList) {
      threads.value = threads.value.filter((thread) => thread.id !== threadId)
      if (router?.currentRoute.value.params.threadId === threadId) {
        void goTo(activeWorkspaceId.value, listView.value, { replace: true })
      }
    }
    void refreshThreadList()
  }

  function canApplyMutationResponse(generation: number) {
    return generation === streamGeneration && connection.value === 'online'
  }

  async function changeThread(id: string, action: ThreadAction) {
    const scope = threadScope.value
    const { workspaceId, backend } = scope
    const run = lifecycle
    const generation = streamGeneration
    const mutation = await api.changeThread(scope, id, action)
    if (run !== lifecycle) return
    const sameScope = workspaceId === activeWorkspaceId.value && backend === activeBackend.value
    if (sameScope && canApplyMutationResponse(generation)) {
      applyThreadMutation(mutation)
      return
    }
    clearMovedThread(workspaceId, backend, id, action)
    if (!sameScope) return
    void refreshThreadList()
    if (id !== selectedThreadId.value) return
    if (action === 'delete') void goTo(workspaceId, listView.value, { replace: true })
    else void refreshThreadHistory()
  }

  function clearMovedThread(workspaceId: string, backend: BackendId, id: string, action: ThreadAction) {
    if (action !== 'unarchive') forgetStoredThread(workspaceId, backend, id, 'active')
    if (action !== 'archive') forgetStoredThread(workspaceId, backend, id, 'archived')
    if (action !== 'delete') return
    const key = draftKey(workspaceId, backend, id)
    drafts.delete(key)
    acceptedMessages.delete(key)
    submissions.delete(key)
  }

  async function act(action: () => Promise<unknown>) {
    const version = navigation.value
    error.value = null
    try {
      await action()
    } catch (cause) {
      if (version === navigation.value) error.value = asError(cause)
    }
  }

  function start(appRouter: Router) {
    if (router) return loadWorkspaces()
    ++lifecycle
    router = appRouter
    stopRoute = watch(appRouter.currentRoute, applyRoute)
    if (typeof window !== 'undefined') window.addEventListener('storage', syncApprovalStorage)
    return loadWorkspaces()
  }

  async function loadWorkspaces() {
    const appRouter = router
    if (!appRouter || catalogPhase.value === 'loading' || catalogPhase.value === 'ready') return
    const run = lifecycle
    const read = new AbortController()
    catalogRead = read
    catalogPhase.value = 'loading'
    catalogError.value = null
    try {
      const [catalog, installed] = await Promise.all([api.workspaces(read.signal), api.backendAvailability(read.signal)])
      if (run !== lifecycle) return
      backendAvailability.value = installed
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
    } finally {
      if (catalogRead === read) catalogRead = undefined
    }
  }

  async function refreshBackendAvailability(signal: AbortSignal) {
    const run = lifecycle
    try {
      const installed = await api.backendAvailability(signal)
      if (signal.aborted || run !== lifecycle || !router) return
      const wasAvailable = hasActiveBackend.value
      backendAvailability.value = installed
      if (wasAvailable !== hasActiveBackend.value || router.currentRoute.value.name === 'home') {
        await applyRoute(router.currentRoute.value)
      }
    } catch {
      // Keep the last known installation status if the refresh fails.
    }
  }

  function stop() {
    ++lifecycle
    ++navigation.value
    catalogRead?.abort()
    catalogRead = undefined
    disconnectEvents()
    cancelListReads()
    cancelHistoryRead()
    resetThreadMutations()
    stopRoute?.()
    stopRoute = undefined
    if (typeof window !== 'undefined') window.removeEventListener('storage', syncApprovalStorage)
    router = undefined
    activeWorkspaceId.value = ''
    activeBackend.value = 'codex'
    backendAvailability.value = undefined
    canDelete.value = false
    canList.value = true
    workspacePreferences.reset()
    currentCatalog = undefined
    catalogPhase.value = 'idle'
    catalogError.value = null
    workspaces.value = []
    threads.value = []
    threadsPhase.value = 'idle'
    listFailure.value = undefined
    listView.value = 'active'
    selectedThreadId.value = null
    selectedThread.value = undefined
    history.value = { turns: [], nextCursor: null }
    live.value = emptyLive
    awaitingLiveSync.value = undefined
    historyPreview.value = undefined
    loadedLists.clear()
    drafts.clear()
    acceptedMessages.clear()
    submissions.clear()
    approvalDecisions.clear()
    threadHistoryPhase.value = 'idle'
    threadHistoryError.value = null
    loadingEarlierTurns.value = false
    error.value = null
    threadCursor.value = null
    connection.value = 'connecting'
  }

  function loadMoreThreads(): Promise<void> | undefined {
    if (loadingMoreThreads.value || !threadCursor.value) return
    if (listJob) {
      const { signal } = listReads
      return listJob.then(() => signal.aborted ? undefined : loadMoreThreads())
    }
    loadingMoreThreads.value = true
    return readList(true)
  }

  async function renameThread(title: string) {
    const id = selectedThreadId.value
    if (!id || !title.trim()) return false
    const scope = threadScope.value
    const version = navigation.value
    const run = lifecycle
    const generation = streamGeneration
    const name = title.trim()
    try {
      const mutation = await api.renameThread(scope, id, name)
      if (run === lifecycle && scope === threadScope.value) {
        if (canApplyMutationResponse(generation)) applyThreadMutation(mutation)
        else {
          void refreshThreadList()
          if (id === selectedThreadId.value) void refreshThreadHistory()
        }
      }
      return true
    } catch (cause) {
      if (version === navigation.value) error.value = asError(cause)
      return false
    }
  }

  function interruptThread() {
    const target = stopTarget.value
    if (target) return act(() => api.interruptThread(threadScope.value, target.threadId, target.turnId))
  }

  function approvalDecision(approvalId: string) {
    return approvalDecisions.get(JSON.stringify([currentDraftKey.value, approvalId]))
  }

  async function decideApproval(approvalId: string, optionId: string) {
    const threadId = selectedThreadId.value
    const threadKey = currentDraftKey.value
    const key = JSON.stringify([threadKey, approvalId])
    if (!threadId || approvalDecisions.has(key) || !live.value.approvals.some(({ id }) => id === approvalId)) return

    const decision: ApprovalDecision = { threadKey, approvalId, optionId, phase: 'submitting' }
    approvalDecisions.set(key, decision)
    let phase: ApprovalDecision['phase'] = 'submitted'
    try {
      await api.decideApproval(threadScope.value, threadId, approvalId, optionId)
    } catch (cause) {
      if (approvalDecisions.get(key) !== decision) return
      if (cause instanceof AppError && ['invalidApproval', 'signInRequired'].includes(cause.code)) {
        approvalDecisions.delete(key)
        throw cause
      }
      if (!(cause instanceof AppError && cause.code === 'approvalResolved')) phase = 'unconfirmed'
    }
    if (approvalDecisions.get(key) !== decision) return
    approvalDecisions.set(key, phase === 'submitted'
      ? { ...decision, phase, confirmedAt: performance.now() }
      : { ...decision, phase })
  }

  return {
    workspace,
    activeWorkspace,
    workspaces,
    catalogPhase,
    catalogError,
    loadWorkspaces,
    activeWorkspaceId,
    activeBackend,
    backendAvailability,
    hasActiveBackend,
    refreshBackendAvailability,
    canArchive,
    canDelete,
    canList,
    workspaceAgent,
    workspaceAgentPreference: (id: string) => workspacePreferences.preferredBackend(id) ?? workspaceAgent(id),
    setWorkspaceAgent,
    approvalMode,
    setApprovalMode,
    addWorkspace,
    closeWorkspace,
    moveWorkspace,
    switchWorkspace,
    threads,
    threadsPhase,
    threadsError,
    refreshThreadList,
    retryThreadList,
    showArchived,
    setArchiveView,
    changeThread,
    threadCursor,
    loadingMoreThreads,
    selectedThreadId,
    selectedThread,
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
    deliveryPhase,
    canCheckDelivery,
    canResend,
    canKeepDraft,
    checkDelivery,
    sendOriginalAgain,
    keepDraft,
    canStop: computed(() => Boolean(stopTarget.value)),
    navigation,
    connection,
    reconnectEvents,
    threadSync,
    error,
    loadingThreadHistory,
    loadingEarlierTurns,
    threadHistoryPhase,
    threadHistoryError,
    refreshThreadHistory,
    outgoingMessage,
    sentMessageTexts,
    active,
    allTurns,
    transcriptTurns,
    threadTitle,
    start,
    stop,
    openThread,
    openDraft,
    showThreadList,
    loadMoreThreads,
    loadEarlierTurns,
    sendMessage,
    renameThread,
    interruptThread,
    approvalDecision,
    decideApproval,
  }
})
