import type { Approval, FileChange, LiveThread, Message, MessageReceipt, MessageResult, ModelCatalog, SendOptions, Thread, ThreadListPage, ThreadAction, ThreadEvent, ThreadHistory, ThreadMutation, Turn, TurnActivity } from '#/shared/threads.ts'
import { activeTurnId, canUseReplayedTurn } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'
import { attachmentName } from '#/shared/attachments.ts'
import { appendSummary, mergeActivity } from '#/server/threads/turn-activity.ts'
import type { AttachmentStore } from '#/server/threads/message-attachments.ts'
import { createMessageReceipts, UnconfirmedMessage } from '#/server/threads/message-receipts.ts'
import { TurnStartRejected } from '#/server/threads/thread-backend.ts'
import type { ThreadBackend, TurnSnapshot } from '#/server/threads/thread-backend.ts'

const completedRuntimeLimit = 128

export type PendingThreadEvent = Exclude<ThreadEvent, { type: 'live' }>
  | { type: 'live'; threadId: string; revision: number }

type ThreadListener = (event: PendingThreadEvent) => void

function mergeMessages(earlier: readonly Message[] = [], latest: readonly Message[] = []) {
  const messages = new Map(earlier.map((message) => [message.id, message]))
  for (const message of latest) messages.set(message.id, message)
  return Array.from(messages.values())
}

function lastTurnId(state: LiveThread) {
  return state.turn?.id ?? state.storedTurnId
}

function isCompletedRuntime(state: LiveThread) {
  return Boolean(lastTurnId(state) && !activeTurnId(state) && !state.approvals.length)
}

export interface ThreadService {
  live(threadId: string): LiveThread
  subscribe(workspace: string, listener: ThreadListener): () => void
  models(workspace: string, provider?: string, threadId?: string): Promise<ModelCatalog>
  listThreads(workspace: string, cursor?: string, archived?: boolean): Promise<ThreadListPage>
  getThreadHistory(workspace: string, threadId: string, cursor?: string): Promise<ThreadHistory>
  sendMessage(workspace: string, threadId: string | undefined, text: string, files?: readonly File[], options?: SendOptions, receiptId?: string): Promise<MessageResult>
  messageReceipt(workspace: string, id: string): Promise<MessageReceipt>
  interruptThread(workspace: string, threadId: string, expectedTurnId: string): Promise<void>
  renameThread(workspace: string, threadId: string, name: string): Promise<ThreadMutation>
  changeThread(workspace: string, threadId: string, action: ThreadAction): Promise<ThreadMutation>
  decideApproval(workspace: string, threadId: string, key: string, optionId: string): void
}

export function createThreadService(backend: ThreadBackend, attachments: AttachmentStore): ThreadService {
  const runtimes = new Map<string, LiveThread>()
  // This local fallback can be replaced by the agent's history for the same turn.
  const disconnectedTurns = new WeakSet<Turn>()
  const subscribers = new Map<string, Set<ThreadListener>>()
  const approvals = new Map<string, { threadId: string; itemId: string; options: Approval['options']; respond: (optionId: string) => void }>()
  const fileChanges = new Map<string, Map<string, FileChange[]>>()
  const starting = new Set<string>()
  const changing = new Set<string>()
  // The first turn can be live before the backend exposes it through stored history.
  const freshThreads = new Map<string, Thread>()
  const managed = new Map<string, string>()
  const receipts = createMessageReceipts((id) => {
    if (!runtimes.has(id) && !starting.has(id)) managed.delete(id)
  }, ({ thread, turnId }) => activeTurnId(live(thread.id)) === turnId)
  let revision = 0
  let metadataRevision = 0
  let processGeneration = 0

  function live(threadId: string): LiveThread {
    return runtimes.get(threadId) ?? { approvals: [], revision: 0 }
  }

  function liveSnapshot(threadId: string): LiveThread {
    // An empty runtime from an HTTP read still supersedes events published before the read.
    return runtimes.get(threadId) ?? { approvals: [], revision }
  }

  function subscribe(workspace: string, listener: ThreadListener) {
    const listeners = subscribers.get(workspace) ?? new Set<ThreadListener>()
    listeners.add(listener)
    subscribers.set(workspace, listeners)
    for (const [threadId, state] of runtimes) {
      if ((state.pendingTurn || (state.turnReceiptId && state.turn?.status === 'inProgress')) &&
        managed.get(threadId) === workspace) {
        listener({ type: 'live', threadId, revision: state.revision })
      }
    }
    return () => {
      if (listeners.delete(listener) && !listeners.size) subscribers.delete(workspace)
    }
  }

  function publish(workspace: string, event: PendingThreadEvent) {
    for (const listener of subscribers.get(workspace) ?? []) listener(event)
  }

  function publishRename(workspace: string, threadId: string, name: string | null) {
    const fresh = freshThreads.get(threadId)
    if (fresh) freshThreads.set(threadId, { ...fresh, name })
    const mutation = { type: 'threadRenamed', threadId, name, revision: ++metadataRevision } as const
    publish(workspace, mutation)
    return mutation
  }

  function clearTurnResources(threadId: string, state: LiveThread) {
    freshThreads.delete(threadId)
    fileChanges.delete(threadId)
    for (const approval of state.approvals) approvals.delete(approval.id)
  }

  function changeThreadPlacement(workspace: string, threadId: string, action: ThreadAction) {
    if (action !== 'unarchive') {
      clearTurnResources(threadId, live(threadId))
      runtimes.delete(threadId)
      managed.delete(threadId)
      receipts.forgetThread(threadId)
    }
    const mutation = { type: 'threadPlacementChanged', threadId, action, revision: ++metadataRevision } as const
    publish(workspace, mutation)
    return mutation
  }

  function pruneCompletedRuntimes() {
    if (runtimes.size <= completedRuntimeLimit) return
    let completed = 0
    for (const state of runtimes.values()) if (isCompletedRuntime(state)) completed++
    for (const [threadId, state] of runtimes) {
      if (completed <= completedRuntimeLimit) break
      // Keep a fast completion available until the send returns.
      if (!isCompletedRuntime(state) || starting.has(threadId) || receipts.isUnconfirmed(threadId)) continue
      runtimes.delete(threadId)
      completed--
      freshThreads.delete(threadId)
      fileChanges.delete(threadId)
      managed.delete(threadId)
    }
  }

  function update(threadId: string, state: Omit<LiveThread, 'revision'>, receiptId?: string) {
    const previous = live(threadId)
    const storedTurnId = state.turn ? undefined : state.storedTurnId
    const turnId = state.turn?.id ?? storedTurnId
    const turnReceiptId = receiptId ?? (turnId === lastTurnId(previous) ? previous.turnReceiptId : undefined)
    const snapshot = { ...state, storedTurnId, turnReceiptId, revision: ++revision }
    const completed = isCompletedRuntime(snapshot)
    if (completed) runtimes.delete(threadId)
    if (turnId || state.pendingTurn || state.approvals.length) runtimes.set(threadId, snapshot)
    else runtimes.delete(threadId)
    const workspace = managed.get(threadId)
    if (workspace !== undefined) {
      publish(workspace, { type: 'live', threadId, revision: snapshot.revision })
      if (state.turn && (turnId !== lastTurnId(previous) ||
        (previous.turn?.status === 'inProgress' && state.turn.status !== 'inProgress'))) {
        publish(workspace, { type: 'threadListInvalidated' })
      }
    }
    if (completed) pruneCompletedRuntimes()
  }

  function confirmTurnReceipt(threadId: string, turnId: string, receiptId?: string) {
    const workspace = managed.get(threadId)
    return workspace !== undefined && receipts.confirmTurn(workspace, threadId, turnId, receiptId, processGeneration)
  }

  function associateTurnReceipt(threadId: string, state: LiveThread, receiptId?: string) {
    if (receiptId && state.turnReceiptId !== receiptId) update(threadId, state, receiptId)
  }

  function rememberStoredTurn(threadId: string, state: LiveThread, turns: Turn[], replayedTurnId?: string) {
    const turn = state.turn
    if (!turn || activeTurnId(state) || state.approvals.length) return state
    if (replayedTurnId !== turn.id && !turns.some(({ id, status }) => id === turn.id && status !== 'inProgress')) return state

    // Keep the identity for late events, but release the body that the provider just supplied.
    const stored = { ...state, turn: undefined, turnIsTransient: undefined, storedTurnId: turn.id }
    runtimes.set(threadId, stored)
    return stored
  }

  type Completion = { transient?: true; receiptId?: string; disconnected?: boolean }

  function finishTurn(threadId: string, turn: Turn, completion: Completion = {}) {
    if (turn.status === 'inProgress') return
    const state = live(threadId)
    const activeId = activeTurnId(state)
    if (activeId && activeId !== turn.id) return

    const currentId = lastTurnId(state)
    if (!activeId && currentId && currentId !== turn.id && receipts.hasAcceptedTurn(threadId, turn.id)) return
    const confirmed = confirmTurnReceipt(threadId, turn.id, completion.receiptId)
    if (state.storedTurnId === turn.id) {
      associateTurnReceipt(threadId, state, completion.receiptId)
      return
    }
    if (!activeId && currentId && currentId !== turn.id && !confirmed && !starting.has(threadId)) return
    storeFinishedTurn(threadId, state, turn, completion)
  }

  function storeFinishedTurn(threadId: string, state: LiveThread, turn: Turn, { transient, receiptId, disconnected }: Completion) {
    const previous = state.turn?.id === turn.id ? state.turn : undefined
    clearTurnResources(threadId, state)
    const finished: Turn = {
      ...turn,
      startedAt: turn.startedAt ?? previous?.startedAt,
      activity: mergeActivity(previous?.activity, turn.activity),
      messages: mergeMessages(previous?.messages, turn.messages).map((message) =>
        message.streaming ? { ...message, streaming: false } : message,
      ),
    }
    if (disconnected) disconnectedTurns.add(finished)
    update(threadId, {
      turnIsTransient: transient,
      turn: finished,
      approvals: [],
    }, receiptId)
  }

  function updateMessage(threadId: string, turnId: string, message: Message, append = false) {
    const state = live(threadId)
    const turn = state.turn
    if (!turn || turn.id !== turnId || turn.status !== 'inProgress') return
    const previous = turn.messages.find((entry) => entry.id === message.id)
    const entry = append
      ? { ...message, text: (previous?.text ?? '') + message.text, streaming: true }
      : message
    const messages = previous
      ? turn.messages.map((current) => current.id === entry.id ? entry : current)
      : [...turn.messages, entry]
    update(threadId, { ...state, turn: { ...turn, messages } })
  }

  function updateActivity(threadId: string, turnId: string, change: (activity?: TurnActivity) => TurnActivity | undefined) {
    const state = live(threadId)
    const turn = state.turn
    if (!turn || turn.id !== turnId || turn.status !== 'inProgress') return
    const activity = change(turn.activity)
    if (activity !== turn.activity) update(threadId, { ...state, turn: { ...turn, activity } })
  }

  function removeApproval(threadId: string, key: string) {
    if (approvals.get(key)?.threadId !== threadId) return
    approvals.delete(key)
    const state = live(threadId)
    update(threadId, { ...state, approvals: state.approvals.filter((item) => item.id !== key) })
  }

  function rememberFileChange(threadId: string, itemId: string, changes: FileChange[]) {
    let items = fileChanges.get(threadId)
    if (!items) {
      items = new Map()
      fileChanges.set(threadId, items)
    }
    items.set(itemId, changes)
    const state = live(threadId)
    if (state.approvals.some((approval) => approvals.get(approval.id)?.itemId === itemId)) {
      update(threadId, {
        ...state,
        approvals: state.approvals.map((approval) =>
          approval.kind === 'changeFiles' && approvals.get(approval.id)?.itemId === itemId
            ? { ...approval, changes }
            : approval,
        ),
      })
    }
  }

  backend.listen((threadId) => managed.has(threadId), (event) => {
    const { threadId } = event
    const workspace = managed.get(threadId)
    if (workspace === undefined) return

    switch (event.type) {
      case 'placementChanged':
        if (!changing.has(threadId)) changeThreadPlacement(workspace, threadId, event.action)
        break
      case 'threadRenamed':
        publishRename(workspace, threadId, event.name)
        break
      case 'turnUpdated': {
        const state = live(threadId)
        if (state.turn?.id === event.turn.id && state.turn.status === 'inProgress') {
          update(threadId, { ...state, turn: event.turn.read() })
        }
        break
      }
      case 'approvalRequested': {
        const state = live(threadId)
        const { approval, itemId, respond } = event
        const entry: Approval = approval.kind === 'changeFiles'
          ? { ...approval, changes: fileChanges.get(threadId)?.get(itemId) ?? approval.changes }
          : approval
        approvals.set(approval.id, { threadId, itemId, options: approval.options, respond })
        update(threadId, { ...state, approvals: [...state.approvals, entry] })
        break
      }
      case 'turnDispatched': {
        const state = live(threadId)
        update(threadId, {
          ...state,
          pendingTurn: { id: event.turnId, receiptId: event.receiptId },
        })
        break
      }
      case 'turnWithdrawn':
        if (live(threadId).pendingTurn?.id === event.turnId) {
          update(threadId, { ...live(threadId), pendingTurn: undefined })
        }
        break
      case 'turnStarted': {
        const state = live(threadId)
        const activeId = activeTurnId(state)
        if (activeId && activeId !== event.turn.id) break
        const observedId = lastTurnId(state)
        if (!activeId && observedId && observedId !== event.turn.id && receipts.hasAcceptedTurn(threadId, event.turn.id)) break
        const receiptId = event.turn.receiptId ?? (state.pendingTurn?.id === event.turn.id ? state.pendingTurn.receiptId : undefined)
        confirmTurnReceipt(threadId, event.turn.id, receiptId)
        const previous = state.turn?.id === event.turn.id ? state.turn : undefined
        if (state.storedTurnId === event.turn.id || (previous && previous.status !== 'inProgress')) {
          associateTurnReceipt(threadId, state, receiptId)
          break
        }
        const started = event.turn.read()
        const turn = previous ? {
          ...previous,
          startedAt: previous.startedAt ?? started.startedAt,
          messages: mergeMessages(started.messages, previous.messages),
          activity: mergeActivity(started.activity, previous.activity),
        } : started
        update(threadId, { ...state, pendingTurn: undefined, turn, turnIsTransient: event.turn.transient }, receiptId)
        break
      }
      case 'turnCompleted':
        finishTurn(threadId, event.turn.read(), { transient: event.turn.transient, receiptId: event.turn.receiptId })
        break
      case 'itemStarted':
      case 'itemCompleted': {
        const { itemId, turnId, message, activity, changes } = event
        if (changes) rememberFileChange(threadId, itemId, changes)
        if (turnId && message) updateMessage(threadId, turnId, message)
        if (turnId && activity) updateActivity(threadId, turnId, (current) => mergeActivity(current, { items: [activity] }))
        if (event.type === 'itemCompleted') fileChanges.get(threadId)?.delete(itemId)
        break
      }
      case 'summaryDelta':
        updateActivity(threadId, event.turnId, (activity) => appendSummary(activity, event.itemId, event.index, event.delta))
        break
      case 'planUpdated':
        updateActivity(threadId, event.turnId, (activity) => mergeActivity(activity, { items: [], plan: event.readPlan() }))
        break
      case 'messageDelta':
        updateMessage(threadId, event.turnId, event.message, true)
        break
      case 'approvalResolved':
        removeApproval(threadId, event.approvalId)
        break
    }
  }, () => {
    ++processGeneration
    freshThreads.clear()
    for (const [threadId, state] of runtimes) {
      const turn = state.turn
      if (state.pendingTurn) {
        clearTurnResources(threadId, state)
        update(threadId, { ...state, pendingTurn: undefined, approvals: [] })
      } else if (turn?.status === 'inProgress') {
        finishTurn(threadId, { ...turn, status: 'failed', error: 'Agent process exited' }, {
          transient: state.turnIsTransient, disconnected: true,
        })
      }
    }
  })

  function applyAcceptedTurn(attempt: Pick<UnconfirmedMessage, 'thread' | 'previousTurnId' | 'processGeneration'>, receiptId: string | undefined, turn: Turn | TurnSnapshot, {
    transient, fresh = false,
  }: { transient?: true; fresh?: boolean } = {}) {
    const { thread, previousTurnId } = attempt
    if (attempt.processGeneration !== processGeneration) return
    const state = live(thread.id)
    const currentId = lastTurnId(state)
    const activeId = activeTurnId(state)
    if (activeId && activeId !== turn.id) return
    if (currentId === turn.id) {
      if ('status' in turn && state.turn?.status === 'inProgress' && turn.status !== 'inProgress') {
        storeFinishedTurn(thread.id, state, turn, { transient, receiptId })
      } else {
        associateTurnReceipt(thread.id, state, receiptId)
      }
      return
    }
    if (activeId !== turn.id && currentId !== previousTurnId) return
    const snapshot = 'read' in turn ? turn.read() : turn
    if (snapshot.status === 'inProgress') {
      if (fresh) freshThreads.set(thread.id, thread)
      update(thread.id, { ...state, pendingTurn: undefined, turn: snapshot, turnIsTransient: transient }, receiptId)
    } else {
      storeFinishedTurn(thread.id, state, snapshot, { transient, receiptId })
    }
  }

  function recoverReceipt(workspace: string, threadId: string) {
    const findTurn = backend.findTurnByReceipt
    return receipts.recover(workspace, threadId, processGeneration, findTurn
      ? (receiptId, latestOnly) => findTurn(threadId, receiptId, { latestOnly })
      : undefined, applyAcceptedTurn)
  }

  async function startMessage(
    workspace: string, threadId: string | undefined, text: string, files: readonly File[] = [],
    options: SendOptions, receiptId?: string,
  ) {
    const { model, effort } = options
    const existingThread = threadId ? await backend.readThread(workspace, threadId) : undefined
    if (existingThread) {
      const id = existingThread.id
      if (changing.has(id)) throw new AppError('threadChanging')
      if (starting.has(id) || activeTurnId(live(id))) throw new AppError('replyRunning', 502)
      starting.add(id)
      try {
        await recoverReceipt(workspace, id)
        if (activeTurnId(live(id))) throw new AppError('replyRunning', 502)
        if (receipts.isUnconfirmed(id)) throw new AppError('previousMessageUnconfirmed')
      } catch (error) {
        starting.delete(id)
        throw error
      }
    }

    let thread = existingThread
    const wasManaged = existingThread ? managed.has(existingThread.id) : false
    let discard: (() => Promise<void>) | undefined
    let discardThread: (() => Promise<void>) | undefined
    let turnRequested = false
    try {
      const prepared = await attachments.prepare(text, files)
      discard = prepared.discard
      if (existingThread) managed.set(existingThread.id, workspace)
      const session = await backend.openThread(workspace, options, existingThread)
      discardThread = session.discardUnstarted
      const targetThread = session.thread
      thread = targetThread
      if (!existingThread) {
        targetThread.preview = text || files.map((file) => attachmentName(file.name)).join(', ')
        freshThreads.set(targetThread.id, targetThread)
        starting.add(targetThread.id)
        managed.set(targetThread.id, workspace)
      }
      const preparedTurn = session.prepareTurn()
      const startTurn = typeof preparedTurn === 'function' ? preparedTurn : await preparedTurn
      const attempt = { thread: targetThread, previousTurnId: lastTurnId(live(targetThread.id)), processGeneration }
      if (receiptId) receipts.associateThread(workspace, receiptId, targetThread.id)
      let unconfirmed: UnconfirmedMessage | undefined
      turnRequested = true
      const turnId = await startTurn(prepared, (response) => {
        if (!unconfirmed) return
        if ('error' in response) {
          if (!receipts.rejectUnconfirmed(unconfirmed, response.error)) return
          if (!wasManaged && !runtimes.has(targetThread.id) && !starting.has(targetThread.id)) managed.delete(targetThread.id)
          void discard?.().catch(() => {})
          return
        }

        let turn: Turn
        try {
          turn = response.turn.read()
        } catch {
          return
        }
        if (!turn.id || !receipts.acceptUnconfirmed(unconfirmed, turn.id)) return
        applyAcceptedTurn(attempt, receiptId, turn, { transient: response.turn.transient, fresh: !existingThread })
      }, receiptId).then((turn) => {
        applyAcceptedTurn(attempt, receiptId, turn, { transient: turn.transient })
        return turn.id
      }, (error: unknown) => {
        if (error instanceof TurnStartRejected) throw error
        // The backend has settled this request. Keep the delivery outcome without blocking a later send.
        if (error instanceof AppError && error.code === 'messageDeliveryUnknown') throw error
        const observed = live(targetThread.id)
        const observedTurnId = lastTurnId(observed)
        if (receiptId && observed.turnReceiptId === receiptId && observedTurnId) return observedTurnId
        unconfirmed = new UnconfirmedMessage(targetThread, attempt.previousTurnId, attempt.processGeneration, discard)
        throw unconfirmed
      })
      if (existingThread && model && model !== thread.model) thread.reasoningEffort = undefined
      if (existingThread && model) thread.model = model
      if (effort) thread.reasoningEffort = effort
      return { thread, turnId }
    } catch (error) {
      if (!turnRequested || error instanceof TurnStartRejected) {
        await Promise.all([discard?.().catch(() => {}), discardThread?.().catch(() => {})])
      }
      if (thread && !existingThread) freshThreads.delete(thread.id)
      if (thread && !wasManaged && !runtimes.has(thread.id) && !(error instanceof UnconfirmedMessage)) managed.delete(thread.id)
      throw error instanceof TurnStartRejected ? error.error : error
    } finally {
      if (thread) starting.delete(thread.id)
      pruneCompletedRuntimes()
    }
  }

  async function messageReceipt(workspace: string, id: string): Promise<MessageReceipt> {
    let accepted
    try {
      accepted = await receipts.read(workspace, id)
    } catch (error) {
      if (!(error instanceof UnconfirmedMessage)) throw error
      await recoverReceipt(workspace, error.thread.id).catch(() => {})
      accepted = await receipts.read(workspace, id)
    }
    if ('status' in accepted) {
      const { threadId } = accepted
      return threadId ? { status: 'pending', snapshot: { threadId, live: liveSnapshot(threadId) } } : { status: 'pending' }
    }
    return { ...accepted, live: liveSnapshot(accepted.thread.id) }
  }

  async function sendMessage(
    workspace: string, threadId: string | undefined, text: string, files: readonly File[] = [],
    options: SendOptions = {}, receiptId?: string,
  ) {
    const accepted = await (receiptId
      ? receipts.submit(workspace, receiptId, () => startMessage(workspace, threadId, text, files, options, receiptId))
      : startMessage(workspace, threadId, text, files, options))
    return { ...accepted, live: liveSnapshot(accepted.thread.id) }
  }

  return {
    live,
    subscribe,
    models: (workspace, provider, threadId) => backend.models(workspace, provider, threadId),
    async listThreads(workspace, cursor, archived = false) {
      const page = await backend.listThreads(workspace, cursor, archived)
      const data = [...page.data]
      if (!archived && !cursor) {
        const storedIds = new Set(data.map((thread) => thread.id))
        data.unshift(...[...freshThreads.values()].reverse().filter((thread) => thread.cwd === workspace && !storedIds.has(thread.id)))
      }
      return { ...page, data }
    },
    async getThreadHistory(workspace: string, threadId: string, cursor?: string): Promise<ThreadHistory> {
      const entry = freshThreads.get(threadId)
      const fresh = !cursor && entry?.cwd === workspace ? entry : undefined
      const before = live(threadId)
      const generation = processGeneration
      if (fresh && (fresh.backend !== 'codex' || before.turn?.status !== 'inProgress')) {
        return { thread: fresh, turns: [], nextCursor: null, live: liveSnapshot(threadId), archived: false }
      }

      const thread = fresh ?? await backend.readThread(workspace, threadId, { preferCached: Boolean(cursor) })
      const history = await backend.readHistory(workspace, threadId, cursor).catch((error: unknown) => {
        if (fresh && error instanceof AppError && error.code === 'threadNotFound') return undefined
        throw error
      })
      if (!history) return { thread, turns: [], nextCursor: null, live: liveSnapshot(threadId), archived: false }
      const { data: turns, nextCursor, archived, replays } = history
      if (thread.backend === 'codex' && generation === processGeneration) {
        const state = live(threadId)
        const trackedId = activeTurnId(state) ?? (state.turn && disconnectedTurns.has(state.turn) ? state.turn.id : undefined)
        const finished = turns.find(({ id, status }) => id === trackedId &&
          (status === 'completed' || status === 'failed' || status === 'interrupted'))
        if (finished) finishTurn(threadId, finished)
      }
      const state = liveSnapshot(threadId)
      const providerReplays = generation === processGeneration ? replays?.map((replay) => {
        if (!replay.complete || state.turn?.id !== replay.turnId) return replay
        const replayed = turns.find(({ id }) => id === replay.rowId)
        return replayed && canUseReplayedTurn(state.turn, replayed) ? replay : { ...replay, complete: false }
      }) : undefined
      const currentReplay = providerReplays?.find(({ turnId }) => turnId === state.turn?.id)
      const snapshot = generation === processGeneration
        ? rememberStoredTurn(threadId, state, turns, currentReplay?.complete ? currentReplay.turnId : undefined)
        : state
      const visibleTurns = currentReplay && !currentReplay.complete ? turns.filter(({ id }) => id !== currentReplay.rowId) : turns
      return { thread, turns: visibleTurns, nextCursor, live: snapshot, archived, replays: providerReplays }
    },
    sendMessage,
    messageReceipt,
    async interruptThread(workspace: string, threadId: string, expectedTurnId: string) {
      if (managed.get(threadId) !== workspace) return
      const currentTurnId = () => activeTurnId(live(threadId))
      const id = currentTurnId()
      if (id && id === expectedTurnId) {
        await backend.interruptTurn(threadId, id, () => currentTurnId() === id)
      }
    },
    async renameThread(workspace: string, threadId: string, name: string) {
      await backend.readThread(workspace, threadId)
      await backend.renameThread(threadId, name)
      // Publish the confirmed app command once, for stored and live threads alike.
      return publishRename(workspace, threadId, name)
    },
    async changeThread(workspace: string, threadId: string, action: ThreadAction) {
      if (starting.has(threadId) || activeTurnId(live(threadId))) throw new AppError('replyRunning')
      if (changing.has(threadId)) throw new AppError('threadChanging')
      changing.add(threadId)
      try {
        await backend.readThread(workspace, threadId)
        await backend.changeThread(threadId, action)
        return changeThreadPlacement(workspace, threadId, action)
      } finally {
        changing.delete(threadId)
      }
    },
    decideApproval(workspace: string, threadId: string, key: string, optionId: string) {
      const approval = approvals.get(key)
      if (managed.get(threadId) !== workspace || !approval || approval.threadId !== threadId) throw new AppError('approvalResolved', 502)
      if (!approval.options.some(({ id }) => id === optionId)) throw new AppError('invalidApproval')
      approval.respond(optionId)
      removeApproval(threadId, key)
    },
  }
}
