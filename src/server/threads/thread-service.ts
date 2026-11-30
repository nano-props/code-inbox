import type { Approval, FileChange, LiveThread, Message, ModelCatalog, ModelOption, Page, PlanStep, SendOptions, Thread, ThreadAction, ThreadEvent, ThreadHistory, ThreadMutation, Turn, TurnActivity } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'
import { attachmentName } from '#/shared/attachments.ts'
import { activityFromItems, appendSummary, mergeActivity, readActivityItem, readFileChanges } from '#/server/threads/turn-activity.ts'
import type { CodexActivityItem } from '#/server/threads/turn-activity.ts'
import { messagePreview, readAttachmentText } from '#/server/threads/message-attachments.ts'
import type { AttachmentStore, TextElement } from '#/server/threads/message-attachments.ts'
import { CodexRequestError } from '#/server/threads/codex-client.ts'
import type { Codex } from '#/server/threads/codex-client.ts'
import { createMessageReceipts, UnconfirmedMessage } from '#/server/threads/message-receipts.ts'

interface CodexItem extends CodexActivityItem {
  text?: string
  content?: { type: string; text?: string; text_elements?: TextElement[] }[]
}

interface CodexTurn {
  id: string
  status: Turn['status']
  startedAt?: number | null
  items: CodexItem[]
  error?: { message: string } | null
}

interface CodexModel {
  model: string
  displayName: string
  hidden?: boolean
  isDefault?: boolean
  supportedReasoningEfforts?: { reasoningEffort: string }[]
  defaultReasoningEffort?: string
}

interface ThreadSettings {
  model?: string
  modelProvider?: string
  reasoningEffort?: string | null
  sandbox?: { type: string }
}

const completedRuntimeLimit = 128

export type PendingThreadEvent = Exclude<ThreadEvent, { type: 'live' }>
  | { type: 'live'; threadId: string; revision: number }

type ThreadListener = (event: PendingThreadEvent) => void

function chatMessage(item: CodexItem): Message | undefined {
  if (item.type === 'agentMessage') {
    return { id: item.id, role: 'assistant', text: item.text ?? '' }
  }
  if (item.type === 'userMessage') {
    const parts = (item.content ?? []).filter((part) => part.type === 'text').map((part) =>
      readAttachmentText(part.text ?? '', part.text_elements),
    )
    const attachments = parts.flatMap((part) => part.attachments ?? [])
    return {
      id: item.id,
      role: 'user',
      text: parts.map((part) => part.text).join('\n'),
      ...(attachments.length ? { attachments } : {}),
    }
  }
}

function threadSummary({ id, name, preview, cwd, updatedAt, model, modelProvider, reasoningEffort }: Thread, uploadDir: string): Thread {
  return {
    id, name, preview: messagePreview(preview, uploadDir), cwd, updatedAt,
    ...(model && { model }), ...(modelProvider && { modelProvider }),
    ...(reasoningEffort && { reasoningEffort }),
  }
}

function chatTurn(turn: CodexTurn): Turn {
  return {
    id: turn.id,
    status: turn.status,
    startedAt: turn.startedAt == null ? undefined : turn.startedAt * 1000,
    messages: turn.items.flatMap((item) => chatMessage(item) ?? []),
    activity: activityFromItems(turn.items, turn.status === 'inProgress' ? 'inProgress' : 'completed'),
    error: turn.error?.message,
  }
}

export function createThreadService(codex: Pick<Codex, 'request' | 'listeners' | 'reply'>, attachments: AttachmentStore) {
  const uploadDir = attachments.directory
  const runtimes = new Map<string, LiveThread>()
  const completedRuntimes = new Set<string>()
  const subscribers = new Map<string, Set<ThreadListener>>()
  const approvals = new Map<string, { id: string | number; threadId: string; itemId: string }>()
  const fileChanges = new Map<string, Map<string, FileChange[]>>()
  const starting = new Map<string, { id: string; previousTurnId?: string } | undefined>()
  const changing = new Set<string>()
  // The first turn can be live before Codex exposes it through stored history.
  const freshThreads = new Map<string, Thread>()
  const managed = new Map<string, string>()
  const receipts = createMessageReceipts((id) => {
    if (!runtimes.has(id) && !starting.has(id)) managed.delete(id)
  })
  let revision = 0
  let metadataRevision = 0
  const changeNotifications = new Map<string, ThreadAction>([
    ['thread/archived', 'archive'],
    ['thread/unarchived', 'unarchive'],
    ['thread/deleted', 'delete'],
  ])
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
      // Keep a fast completion available until its turn/start response is handled.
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

  function updateItemActivity(threadId: string, turnId: string, item: CodexItem, completed: boolean) {
    const entry = readActivityItem(item, completed ? 'completed' : 'inProgress')
    if (entry) updateActivity(threadId, turnId, (activity) => mergeActivity(activity, { items: [entry] }))
  }

  function removeApproval(threadId: string, requestId: string | number) {
    const key = JSON.stringify(requestId)
    if (approvals.get(key)?.threadId !== threadId) return
    approvals.delete(key)
    const state = live(threadId)
    update(threadId, { ...state, approvals: state.approvals.filter((item) => item.id !== key) })
  }

  function rememberFileChange(threadId: string, item: CodexItem) {
    if (item.type !== 'fileChange' || !item.changes?.length) return
    const changes = readFileChanges(item.changes)
    let items = fileChanges.get(threadId)
    if (!items) {
      items = new Map()
      fileChanges.set(threadId, items)
    }
    items.set(item.id, changes)
    const state = live(threadId)
    if (state.approvals.some((approval) => approvals.get(approval.id)?.itemId === item.id)) {
      update(threadId, {
        ...state,
        approvals: state.approvals.map((approval) =>
          approval.kind === 'changeFiles' && approvals.get(approval.id)?.itemId === item.id
            ? { ...approval, changes }
            : approval,
        ),
      })
    }
  }

  codex.listeners.add(({ method, params, id }) => {
    const event = params as {
      threadId?: string
      turnId?: string
      turn: CodexTurn
      item: CodexItem
      itemId: string
      delta: string
      summaryIndex: number
      plan: PlanStep[]
      explanation?: string | null
      requestId: number | string
      reason?: string | null
      command?: string | null
      cwd?: string | null
      grantRoot?: string | null
    } | undefined
    const threadId = event?.threadId
    if (id !== undefined && method) {
      const command = method === 'item/commandExecution/requestApproval'
      const fileChange = method === 'item/fileChange/requestApproval'
      if ((command || fileChange) && event && threadId && managed.has(threadId)) {
        const key = JSON.stringify(id)
        const state = live(threadId)
        const common = { id: key, reason: event.reason ?? undefined }
        const approval: Approval = command
          ? { ...common, kind: 'runCommand', command: event.command ?? undefined, cwd: event.cwd ?? undefined }
          : {
            ...common, kind: 'changeFiles', grantRoot: event.grantRoot ?? undefined,
            changes: fileChanges.get(threadId)?.get(event.itemId),
          }
        approvals.set(key, { id, threadId, itemId: event.itemId })
        update(threadId, { ...state, approvals: [...state.approvals, approval] })
      } else {
        codex.reply({ id, error: { code: -32601, message: 'This request is unavailable in code-inbox' } })
      }
      return
    }
    if (!threadId || !event) return
    const workspace = managed.get(threadId)
    const change = method ? changeNotifications.get(method) : undefined
    if (change) {
      if (workspace !== undefined && !changing.has(threadId)) changeThreadPlacement(workspace, threadId, change)
      return
    }
    if (workspace === undefined) return
    switch (method) {
      case 'turn/started':
        receipts.confirmTurn(threadId, event.turn.id)
        update(threadId, { ...live(threadId), turn: chatTurn(event.turn) })
        break
      case 'turn/completed': {
        receipts.confirmTurn(threadId, event.turn.id)
        freshThreads.delete(threadId)
        fileChanges.delete(threadId)
        const state = live(threadId)
        const turn = chatTurn(event.turn)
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
      case 'item/started':
        rememberFileChange(threadId, event.item)
        if (event.turnId) updateItemActivity(threadId, event.turnId, event.item, false)
        break
      case 'item/completed': {
        const message = chatMessage(event.item)
        if (message && event.turnId) updateMessage(threadId, event.turnId, message)
        if (event.turnId) updateItemActivity(threadId, event.turnId, event.item, true)
        fileChanges.get(threadId)?.delete(event.item.id)
        break
      }
      case 'item/reasoning/summaryTextDelta':
        if (event.turnId) {
          updateActivity(threadId, event.turnId, (activity) => appendSummary(activity, event.itemId, event.summaryIndex, event.delta))
        }
        break
      case 'turn/plan/updated':
        if (event.turnId) {
          updateActivity(threadId, event.turnId, (activity) => mergeActivity(activity, {
            items: [],
            plan: {
              explanation: event.explanation?.slice(0, 2000),
              steps: event.plan.slice(0, 20).map(({ step, status }) => ({ step: step.slice(0, 1000), status })),
            },
          }))
        }
        break
      case 'item/agentMessage/delta':
        if (event.turnId) {
          updateMessage(threadId, event.turnId, { id: event.itemId, role: 'assistant', text: event.delta }, true)
        }
        break
      case 'serverRequest/resolved':
        removeApproval(threadId, event.requestId)
        break
    }
  })

  async function read(workspace: string, threadId: string) {
    const { thread } = await codex.request<{ thread: Thread }>('thread/read', { threadId }).catch((error: unknown) => {
      if (error instanceof CodexRequestError &&
        (error.message.startsWith('thread not loaded: ') || error.message.startsWith('invalid thread id: '))) {
        throw new AppError('threadNotFound', 404)
      }
      throw error
    })
    if (thread.cwd !== workspace) throw new AppError('wrongWorkspace', 502)
    return threadSummary(thread, uploadDir)
  }

  async function isArchived(workspace: string, threadId: string) {
    const { data } = await codex.request<Page<Thread>>('thread/list', {
      cwd: workspace, includedThreadIds: [threadId], modelProviders: [], archived: true, limit: 1,
    })
    return data.some((thread) => thread.id === threadId)
  }

  async function workspaceSandboxPolicy(workspace: string) {
    const { config } = await codex.request<{
      config: {
        sandbox_workspace_write?: {
          writable_roots?: string[]
          network_access?: boolean
          exclude_tmpdir_env_var?: boolean
          exclude_slash_tmp?: boolean
        } | null
      }
    }>('config/read', { cwd: workspace })
    const settings = config.sandbox_workspace_write
    return {
      type: 'workspaceWrite',
      writableRoots: settings?.writable_roots,
      networkAccess: settings?.network_access,
      excludeTmpdirEnvVar: settings?.exclude_tmpdir_env_var,
      excludeSlashTmp: settings?.exclude_slash_tmp,
    }
  }

  async function startMessage(
    workspace: string, threadId: string | undefined, text: string, files: readonly File[] = [],
    { model, effort, approvalPolicy = 'on-request', sandbox }: SendOptions, receiptId?: string,
  ) {
    const fullAccess = sandbox === 'danger-full-access'
    const options = {
      sandbox: fullAccess ? 'danger-full-access' : 'workspace-write',
      approvalPolicy: fullAccess ? 'never' : approvalPolicy,
    }
    const existingThread = threadId ? await read(workspace, threadId) : undefined
    if (existingThread) {
      const id = existingThread.id
      if (changing.has(id)) throw new AppError('threadChanging')
      if (starting.has(id) || live(id).turn?.status === 'inProgress') throw new AppError('replyRunning', 502)
      if (receipts.isUnconfirmed(id)) throw new AppError('previousMessageUnconfirmed')
      starting.set(id, undefined)
    }

    let thread = existingThread
    const wasManaged = existingThread ? managed.has(existingThread.id) : false
    let threadSandbox: ThreadSettings['sandbox']
    let discard: (() => Promise<void>) | undefined
    let turnRequested = false
    try {
      const prepared = await attachments.prepare(text, files)
      discard = prepared.discard
      if (thread) {
        managed.set(thread.id, workspace)
        const resumed = await codex.request<ThreadSettings>(
          'thread/resume', { ...options, cwd: workspace, threadId: thread.id, excludeTurns: true },
        )
        thread.model ??= resumed.model
        thread.modelProvider ??= resumed.modelProvider
        thread.reasoningEffort ??= resumed.reasoningEffort ?? undefined
        threadSandbox = resumed.sandbox
      } else {
        const started = await codex.request<ThreadSettings & { thread: Thread }>(
          'thread/start', { ...options, cwd: workspace, model },
        )
        threadSandbox = started.sandbox
        thread = threadSummary({
          ...started.thread,
          model: started.model ?? started.thread.model,
          modelProvider: started.modelProvider ?? started.thread.modelProvider,
          reasoningEffort: started.reasoningEffort ?? started.thread.reasoningEffort,
        }, uploadDir)
        thread.preview = text || files.map((file) => attachmentName(file.name)).join(', ')
        freshThreads.set(thread.id, thread)
        starting.set(thread.id, undefined)
        managed.set(thread.id, workspace)
      }
      const targetThread = thread
      const inheritedEffort = existingThread && (!model || model === thread.model) ? thread.reasoningEffort : undefined
      // A resumed live thread can retain the previous turn's sandbox.
      const sandboxPolicy = fullAccess
        ? { type: 'dangerFullAccess' }
        : threadSandbox?.type === 'dangerFullAccess' ? await workspaceSandboxPolicy(workspace) : undefined
      const previousTurnId = live(targetThread.id).turn?.id
      if (receiptId) starting.set(targetThread.id, { id: receiptId, previousTurnId })
      let unconfirmed: UnconfirmedMessage | undefined
      turnRequested = true
      const turnId = await codex.request<{ turn: CodexTurn }>('turn/start', {
        threadId: targetThread.id, input: prepared.input,
        model: existingThread ? model ?? thread.model : undefined,
        effort: effort ?? inheritedEffort,
        approvalPolicy: options.approvalPolicy,
        sandboxPolicy,
      }, (error) => {
        if (!unconfirmed || !receipts.rejectUnconfirmed(unconfirmed, error)) return
        if (!wasManaged && !runtimes.has(targetThread.id) && !starting.has(targetThread.id)) managed.delete(targetThread.id)
        void discard?.().catch(() => {})
      }).then(({ turn }) => {
        const state = live(targetThread.id)
        if (state.turn?.id !== turn.id) update(targetThread.id, { ...state, turn: chatTurn(turn) })
        return turn.id
      }, (error: unknown) => {
        if (error instanceof CodexRequestError) throw error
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
      if (!turnRequested || error instanceof CodexRequestError) {
        await discard?.().catch(() => {})
        if (thread && !wasManaged && !runtimes.has(thread.id)) managed.delete(thread.id)
      }
      if (thread && !existingThread) freshThreads.delete(thread.id)
      throw error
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
    workspaceFor: (threadId: string) => managed.get(threadId),
    async models(workspace: string, provider?: string): Promise<ModelCatalog> {
      const config = provider ? undefined : (await codex.request<{
        config: { model?: string | null; model_provider?: string | null; model_reasoning_effort?: string | null }
      }>('config/read', { cwd: workspace })).config
      const models = new Map<string, ModelOption>()
      let defaultModel = config?.model ?? null
      let cursor: string | null = null
      do {
        const page: Page<CodexModel> = await codex.request('model/list', {
          modelProvider: provider ?? config?.model_provider ?? undefined, includeHidden: false, cursor,
        })
        for (const { model, displayName, hidden, isDefault, supportedReasoningEfforts, defaultReasoningEffort } of page.data) {
          if (isDefault) defaultModel ??= model
          if (!hidden) models.set(model, {
            model, displayName, defaultReasoningEffort,
            reasoningEfforts: [...new Set(supportedReasoningEfforts?.map(({ reasoningEffort }) => reasoningEffort))],
          })
        }
        cursor = page.nextCursor
      } while (cursor)
      return {
        models: [...models.values()], defaultModel,
        defaultReasoningEffort: config?.model_reasoning_effort ?? (defaultModel ? models.get(defaultModel)?.defaultReasoningEffort : undefined) ?? null,
      }
    },
    async listThreads(workspace: string, cursor?: string, archived = false) {
      const page = await codex.request<Page<Thread>>('thread/list', {
        cwd: workspace, sourceKinds: ['cli', 'vscode', 'appServer'], modelProviders: [],
        sortKey: 'updated_at', limit: 40, cursor, archived,
      })
      const data = page.data.map((thread) => threadSummary(thread, uploadDir))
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

      const thread = await read(workspace, threadId)
      const historyPage = codex.request<Page<CodexTurn>>('thread/turns/list', {
        threadId, cursor, itemsView: 'full', sortDirection: 'desc', limit: 25,
      })
      const [page, archived] = await Promise.all([historyPage, isArchived(workspace, threadId)])
      return { thread, turns: page.data.map(chatTurn), nextCursor: page.nextCursor, live: live(threadId), archived }
    },
    sendMessage,
    messageReceipt,
    async interruptThread(workspace: string, threadId: string) {
      if (managed.get(threadId) !== workspace) return
      const turn = live(threadId).turn
      if (turn?.status === 'inProgress') {
        await codex.request('turn/interrupt', { threadId, turnId: turn.id })
      }
    },
    async renameThread(workspace: string, threadId: string, name: string) {
      await read(workspace, threadId)
      await codex.request('thread/name/set', { threadId, name })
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
        await read(workspace, threadId)
        await codex.request(`thread/${action}`, { threadId })
        return changeThreadPlacement(workspace, threadId, action)
      } finally {
        changing.delete(threadId)
      }
    },
    decideApproval(workspace: string, threadId: string, key: string, accept: boolean) {
      const approval = approvals.get(key)
      if (managed.get(threadId) !== workspace || !approval || approval.threadId !== threadId) throw new AppError('approvalResolved', 502)
      codex.reply({ id: approval.id, result: { decision: accept ? 'accept' : 'decline' } })
      removeApproval(threadId, approval.id)
    },
  }
}
