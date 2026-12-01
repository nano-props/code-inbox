import type { Approval, FileChange, LiveThread, Message, MessageResult, ModelCatalog, SendOptions, Thread, ThreadListPage, ThreadAction, ThreadEvent, ThreadHistory, ThreadMutation, TurnActivity } from '#/shared/threads.ts'
import { hasFinishedTransientTurn } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'
import { attachmentName } from '#/shared/attachments.ts'
import { appendSummary, mergeActivity } from '#/server/threads/turn-activity.ts'
import type { AttachmentStore } from '#/server/threads/message-attachments.ts'
import { createMessageReceipts, UnconfirmedMessage } from '#/server/threads/message-receipts.ts'
import { TurnStartRejected } from '#/server/threads/thread-backend.ts'
import type { ThreadBackend } from '#/server/threads/thread-backend.ts'

const completedRuntimeLimit = 128

export type PendingThreadEvent = Exclude<ThreadEvent, { type: 'live' }>
  | { type: 'live'; threadId: string; revision: number }

type ThreadListener = (event: PendingThreadEvent) => void

export interface ThreadService {
  live(threadId: string): LiveThread
  subscribe(workspace: string, listener: ThreadListener): () => void
  models(workspace: string, provider?: string, threadId?: string): Promise<ModelCatalog>
  listThreads(workspace: string, cursor?: string, archived?: boolean): Promise<ThreadListPage>
  getThreadHistory(workspace: string, threadId: string, cursor?: string): Promise<ThreadHistory>
  sendMessage(workspace: string, threadId: string | undefined, text: string, files?: readonly File[], options?: SendOptions, receiptId?: string): Promise<MessageResult>
  messageReceipt(workspace: string, id: string): Promise<MessageResult>
  interruptThread(workspace: string, threadId: string): Promise<void>
  renameThread(workspace: string, threadId: string, name: string): Promise<ThreadMutation>
  changeThread(workspace: string, threadId: string, action: ThreadAction): Promise<ThreadMutation>
  decideApproval(workspace: string, threadId: string, key: string, optionId: string): void
}

export function createThreadService(backend: ThreadBackend, attachments: AttachmentStore): ThreadService {
  const runtimes = new Map<string, LiveThread>()
  const completedRuntimes = new Set<string>()
  const subscribers = new Map<string, Set<ThreadListener>>()
  const approvals = new Map<string, { threadId: string; itemId: string; options: Approval['options']; respond: (optionId: string) => void }>()
  const fileChanges = new Map<string, Map<string, FileChange[]>>()
  const starting = new Map<string, { id: string; previousTurnId?: string } | undefined>()
  const changing = new Set<string>()
  // The first turn can be live before the backend exposes it through stored history.
  const freshThreads = new Map<string, Thread>()
  const managed = new Map<string, string>()
  const receipts = createMessageReceipts((id) => {
    if (!runtimes.has(id) && !starting.has(id)) managed.delete(id)
  })
  let revision = 0
  let metadataRevision = 0
  let processGeneration = 0

  function live(threadId: string): LiveThread {
    return runtimes.get(threadId) ?? { approvals: [], revision: 0 }
  }

  function subscribe(workspace: string, listener: ThreadListener) {
    const listeners = subscribers.get(workspace) ?? new Set<ThreadListener>()
    listeners.add(listener)
    subscribers.set(workspace, listeners)
    for (const [threadId, state] of runtimes) {
      if (state.pendingTurn && managed.get(threadId) === workspace) {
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

  function changeThreadPlacement(workspace: string, threadId: string, action: ThreadAction) {
    if (action !== 'unarchive') {
      for (const approval of live(threadId).approvals) approvals.delete(approval.id)
      runtimes.delete(threadId)
      completedRuntimes.delete(threadId)
      fileChanges.delete(threadId)
      freshThreads.delete(threadId)
      managed.delete(threadId)
      receipts.forgetThread(threadId)
    }
    const mutation = { type: 'threadPlacementChanged', threadId, action, revision: ++metadataRevision } as const
    publish(workspace, mutation)
    return mutation
  }

  function pruneCompletedRuntimes() {
    for (const threadId of completedRuntimes) {
      if (completedRuntimes.size <= completedRuntimeLimit) break
      // Keep a fast completion available until the send returns.
      if (starting.has(threadId) || receipts.isUnconfirmed(threadId)) continue
      completedRuntimes.delete(threadId)
      runtimes.delete(threadId)
      freshThreads.delete(threadId)
      fileChanges.delete(threadId)
      managed.delete(threadId)
    }
  }

  function update(threadId: string, state: Omit<LiveThread, 'revision'>) {
    const previous = live(threadId)
    const startingReceipt = starting.get(threadId)
    const turnId = state.turn?.id
    const turnReceiptId = turnId === previous.turn?.id
      ? previous.turnReceiptId
      : turnId !== startingReceipt?.previousTurnId ? startingReceipt?.id : undefined
    const snapshot = { ...state, turnReceiptId, revision: ++revision }
    if (state.turn || state.pendingTurn || state.approvals.length) runtimes.set(threadId, snapshot)
    else runtimes.delete(threadId)
    completedRuntimes.delete(threadId)
    if (state.turn && state.turn.status !== 'inProgress' && !state.approvals.length) {
      completedRuntimes.add(threadId)
    }
    const workspace = managed.get(threadId)
    if (workspace !== undefined) {
      publish(workspace, { type: 'live', threadId, revision: snapshot.revision })
      if (state.turn && (turnId !== previous.turn?.id ||
        (previous.turn?.status === 'inProgress' && state.turn.status !== 'inProgress'))) {
        publish(workspace, { type: 'threadListInvalidated' })
      }
    }
    pruneCompletedRuntimes()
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
      case 'turnUpdated':
        if (live(threadId).turn?.id === event.turn.id) update(threadId, { ...live(threadId), turn: event.turn.read() })
        break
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
          ...(hasFinishedTransientTurn(state) && { turn: undefined, turnIsTransient: undefined }),
          pendingTurn: { id: event.turnId, receiptId: starting.get(threadId)?.id },
        })
        break
      }
      case 'turnWithdrawn':
        if (live(threadId).pendingTurn?.id === event.turnId) {
          update(threadId, { ...live(threadId), pendingTurn: undefined })
        }
        break
      case 'turnStarted':
        receipts.confirmTurn(threadId, event.turn.id, processGeneration)
        update(threadId, { ...live(threadId), pendingTurn: undefined, turn: event.turn.read(), turnIsTransient: event.turn.transient })
        break
      case 'turnCompleted': {
        receipts.confirmTurn(threadId, event.turn.id, processGeneration)
        freshThreads.delete(threadId)
        fileChanges.delete(threadId)
        const state = live(threadId)
        const turn = event.turn.read()
        const previous = state.turn?.id === turn.id ? state.turn : undefined
        const messages = new Map(previous?.messages.map((message) => [message.id, message]))
        for (const message of turn.messages) messages.set(message.id, message)
        for (const approval of state.approvals) approvals.delete(approval.id)
        update(threadId, {
          turnIsTransient: event.turn.transient,
          turn: {
            ...turn,
            activity: mergeActivity(previous?.activity, turn.activity),
            messages: Array.from(messages.values(), (message) =>
              message.streaming ? { ...message, streaming: false } : message,
            ),
          },
          approvals: [],
        })
        break
      }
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
    for (const [threadId, state] of runtimes) {
      const turn = state.turn
      if (turn?.status !== 'inProgress' && !state.pendingTurn) continue
      for (const approval of state.approvals) approvals.delete(approval.id)
      freshThreads.delete(threadId)
      fileChanges.delete(threadId)
      update(threadId, {
        turnIsTransient: state.turnIsTransient,
        turn: turn?.status === 'inProgress'
          ? { ...turn, status: 'failed', error: 'Agent process exited', messages: turn.messages.map((message) => ({ ...message, streaming: false })) }
          : turn,
        approvals: [],
      })
    }
  })

  function recoverReceipt(workspace: string, threadId: string) {
    const findTurn = backend.findTurnByReceipt
    return receipts.recover(workspace, threadId, processGeneration, findTurn
      ? (receiptId) => findTurn(threadId, receiptId)
      : undefined)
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
      if (starting.has(id) || live(id).turn?.status === 'inProgress') throw new AppError('replyRunning', 502)
      starting.set(id, undefined)
      try {
        await recoverReceipt(workspace, id)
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
        starting.set(targetThread.id, undefined)
        managed.set(targetThread.id, workspace)
      }
      const preparedTurn = session.prepareTurn()
      const startTurn = typeof preparedTurn === 'function' ? preparedTurn : await preparedTurn
      const previousTurnId = live(targetThread.id).turn?.id
      if (receiptId) starting.set(targetThread.id, { id: receiptId, previousTurnId })
      let unconfirmed: UnconfirmedMessage | undefined
      const generation = processGeneration
      turnRequested = true
      const turnId = await startTurn(prepared, (error) => {
        if (!unconfirmed || !receipts.rejectUnconfirmed(unconfirmed, error)) return
        if (!wasManaged && !runtimes.has(targetThread.id) && !starting.has(targetThread.id)) managed.delete(targetThread.id)
        void discard?.().catch(() => {})
      }, receiptId).then((turn) => {
        const state = live(targetThread.id)
        const { id } = turn
        if (state.turn?.id !== id) update(targetThread.id, { ...state, turn: turn.read(), turnIsTransient: turn.transient })
        return id
      }, (error: unknown) => {
        if (error instanceof TurnStartRejected) throw error
        // The backend has settled this request. Keep the delivery outcome without blocking a later send.
        if (error instanceof AppError && error.code === 'messageDeliveryUnknown') throw error
        const observed = live(targetThread.id).turn
        if (!observed || observed.id === previousTurnId) {
          unconfirmed = new UnconfirmedMessage(targetThread, previousTurnId, generation, discard)
          throw unconfirmed
        }
        return observed.id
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

  async function messageReceipt(workspace: string, id: string) {
    let accepted
    try {
      accepted = await receipts.read(workspace, id)
    } catch (error) {
      if (!(error instanceof UnconfirmedMessage)) throw error
      await recoverReceipt(workspace, error.thread.id).catch(() => { throw error })
      accepted = await receipts.read(workspace, id)
    }
    return { ...accepted, live: live(accepted.thread.id) }
  }

  async function sendMessage(
    workspace: string, threadId: string | undefined, text: string, files: readonly File[] = [],
    options: SendOptions = {}, receiptId?: string,
  ) {
    const accepted = await (receiptId
      ? receipts.submit(workspace, receiptId, () => startMessage(workspace, threadId, text, files, options, receiptId))
      : startMessage(workspace, threadId, text, files, options))
    return { ...accepted, live: live(accepted.thread.id) }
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
      const fresh = freshThreads.get(threadId)
      if (fresh?.cwd === workspace && !cursor) {
        return { thread: fresh, turns: [], nextCursor: null, live: live(threadId), archived: false }
      }

      const before = live(threadId)
      const thread = await backend.readThread(workspace, threadId, { preferCached: Boolean(cursor) })
      const { data: turns, nextCursor, archived } = await backend.readHistory(workspace, threadId, cursor)
      const state = live(threadId)
      // A newer completion may have raced with the history read. Return it until the next read.
      const snapshot = hasFinishedTransientTurn(before) && before.turn?.id === state.turn?.id
        ? { ...state, turn: undefined, turnIsTransient: undefined, turnReceiptId: undefined }
        : state
      return { thread, turns, nextCursor, live: snapshot, archived }
    },
    sendMessage,
    messageReceipt,
    async interruptThread(workspace: string, threadId: string) {
      if (managed.get(threadId) !== workspace) return
      function currentTurnId() {
        const { pendingTurn, turn } = live(threadId)
        return pendingTurn?.id ?? (turn?.status === 'inProgress' ? turn.id : undefined)
      }
      const id = currentTurnId()
      if (id) await backend.interruptTurn(threadId, id, () => currentTurnId() === id)
    },
    async renameThread(workspace: string, threadId: string, name: string) {
      await backend.readThread(workspace, threadId)
      await backend.renameThread(threadId, name)
      // Publish the confirmed app command once, for stored and live threads alike.
      return publishRename(workspace, threadId, name)
    },
    async changeThread(workspace: string, threadId: string, action: ThreadAction) {
      if (starting.has(threadId) || live(threadId).turn?.status === 'inProgress') throw new AppError('replyRunning')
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
