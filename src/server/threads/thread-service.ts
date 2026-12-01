import type { Approval, FileChange, LiveThread, Message, ModelCatalog, Page, SendOptions, Thread, ThreadAction, ThreadEvent, ThreadHistory, ThreadMutation, TurnActivity } from '#/shared/threads.ts'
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

type MessageResult = { thread: Thread; turnId: string; live: LiveThread }

export interface ThreadService {
  live(threadId: string): LiveThread
  subscribe(workspace: string, listener: ThreadListener): () => void
  models(workspace: string, provider?: string): Promise<ModelCatalog>
  listThreads(workspace: string, cursor?: string, archived?: boolean): Promise<Page<Thread>>
  getThreadHistory(workspace: string, threadId: string, cursor?: string): Promise<ThreadHistory>
  sendMessage(workspace: string, threadId: string | undefined, text: string, files?: readonly File[], options?: SendOptions, receiptId?: string): Promise<MessageResult>
  messageReceipt(workspace: string, id: string): Promise<MessageResult>
  interruptThread(workspace: string, threadId: string): Promise<void>
  renameThread(workspace: string, threadId: string, name: string): Promise<ThreadMutation>
  changeThread(workspace: string, threadId: string, action: ThreadAction): Promise<ThreadMutation>
  decideApproval(workspace: string, threadId: string, key: string, accept: boolean): void
}

export function createThreadService(backend: ThreadBackend, attachments: AttachmentStore): ThreadService {
  const runtimes = new Map<string, LiveThread>()
  const completedRuntimes = new Set<string>()
  const subscribers = new Map<string, Set<ThreadListener>>()
  const approvals = new Map<string, { threadId: string; itemId: string; respond: (accept: boolean) => void }>()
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

  function live(threadId: string): LiveThread {
    return runtimes.get(threadId) ?? { approvals: [], revision: 0 }
  }

  function subscribe(workspace: string, listener: ThreadListener) {
    const listeners = subscribers.get(workspace) ?? new Set<ThreadListener>()
    listeners.add(listener)
    subscribers.set(workspace, listeners)
    return () => {
      if (listeners.delete(listener) && !listeners.size) subscribers.delete(workspace)
    }
  }

  function publish(workspace: string, event: PendingThreadEvent) {
    for (const listener of subscribers.get(workspace) ?? []) listener(event)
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
    runtimes.set(threadId, snapshot)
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
      case 'approvalRequested': {
        const state = live(threadId)
        const { approval, itemId, respond } = event
        const entry: Approval = approval.kind === 'changeFiles'
          ? { ...approval, changes: fileChanges.get(threadId)?.get(itemId) ?? approval.changes }
          : approval
        approvals.set(approval.id, { threadId, itemId, respond })
        update(threadId, { ...state, approvals: [...state.approvals, entry] })
        break
      }
      case 'turnStarted':
        receipts.confirmTurn(threadId, event.turn.id)
        update(threadId, { ...live(threadId), turn: event.turn.read() })
        break
      case 'turnCompleted': {
        receipts.confirmTurn(threadId, event.turn.id)
        freshThreads.delete(threadId)
        fileChanges.delete(threadId)
        const state = live(threadId)
        const turn = event.turn.read()
        const previous = state.turn?.id === turn.id ? state.turn : undefined
        const messages = new Map(previous?.messages.map((message) => [message.id, message]))
        for (const message of turn.messages) messages.set(message.id, message)
        for (const approval of state.approvals) approvals.delete(approval.id)
        update(threadId, {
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
  })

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
      if (receipts.isUnconfirmed(id)) throw new AppError('previousMessageUnconfirmed')
      starting.set(id, undefined)
    }

    let thread = existingThread
    const wasManaged = existingThread ? managed.has(existingThread.id) : false
    let discard: (() => Promise<void>) | undefined
    let turnRequested = false
    try {
      const prepared = await attachments.prepare(text, files)
      discard = prepared.discard
      if (existingThread) managed.set(existingThread.id, workspace)
      const session = await backend.openThread(workspace, options, existingThread)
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
      turnRequested = true
      const turnId = await startTurn(prepared, (error) => {
        if (!unconfirmed || !receipts.rejectUnconfirmed(unconfirmed, error)) return
        if (!wasManaged && !runtimes.has(targetThread.id) && !starting.has(targetThread.id)) managed.delete(targetThread.id)
        void discard?.().catch(() => {})
      }).then((turn) => {
        const state = live(targetThread.id)
        const { id } = turn
        if (state.turn?.id !== id) update(targetThread.id, { ...state, turn: turn.read() })
        return id
      }, (error: unknown) => {
        if (error instanceof TurnStartRejected) throw error
        const observed = live(targetThread.id).turn
        if (!observed || observed.id === previousTurnId) {
          unconfirmed = new UnconfirmedMessage(targetThread, previousTurnId)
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
        await discard?.().catch(() => {})
        if (thread && !wasManaged && !runtimes.has(thread.id)) managed.delete(thread.id)
      }
      if (thread && !existingThread) freshThreads.delete(thread.id)
      throw error instanceof TurnStartRejected ? error.error : error
    } finally {
      if (thread) starting.delete(thread.id)
      pruneCompletedRuntimes()
    }
  }

  async function messageReceipt(workspace: string, id: string) {
    const accepted = await receipts.read(workspace, id)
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
    models: (workspace, provider) => backend.models(workspace, provider),
    async listThreads(workspace, cursor, archived = false) {
      const page = await backend.listThreads(workspace, cursor, archived)
      const data = [...page.data]
      if (!archived && !cursor) {
        const storedIds = new Set(data.map((thread) => thread.id))
        data.unshift(...[...freshThreads.values()].reverse().filter((thread) => thread.cwd === workspace && !storedIds.has(thread.id)))
      }
      return { data, nextCursor: page.nextCursor }
    },
    async getThreadHistory(workspace: string, threadId: string, cursor?: string): Promise<ThreadHistory> {
      const fresh = freshThreads.get(threadId)
      if (fresh?.cwd === workspace && !cursor) {
        return { thread: fresh, turns: [], nextCursor: null, live: live(threadId), archived: false }
      }

      const thread = await backend.readThread(workspace, threadId)
      const { data: turns, nextCursor, archived } = await backend.readHistory(workspace, threadId, cursor)
      return { thread, turns, nextCursor, live: live(threadId), archived }
    },
    sendMessage,
    messageReceipt,
    async interruptThread(workspace: string, threadId: string) {
      if (managed.get(threadId) !== workspace) return
      const turn = live(threadId).turn
      if (turn?.status === 'inProgress') {
        await backend.interruptTurn(threadId, turn.id)
      }
    },
    async renameThread(workspace: string, threadId: string, name: string) {
      await backend.readThread(workspace, threadId)
      await backend.renameThread(threadId, name)
      // Publish the confirmed app command once, for stored and live threads alike.
      const fresh = freshThreads.get(threadId)
      if (fresh) freshThreads.set(threadId, { ...fresh, name })
      const mutation = { type: 'threadRenamed', threadId, name, revision: ++metadataRevision } as const satisfies ThreadMutation
      publish(workspace, mutation)
      return mutation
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
    decideApproval(workspace: string, threadId: string, key: string, accept: boolean) {
      const approval = approvals.get(key)
      if (managed.get(threadId) !== workspace || !approval || approval.threadId !== threadId) throw new AppError('approvalResolved', 502)
      approval.respond(accept)
      removeApproval(threadId, key)
    },
  }
}
