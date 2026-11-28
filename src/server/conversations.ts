import type { Approval, LiveThread, Message, Page, Thread, ThreadAction, Turn } from '../shared/chat.ts'
import { AppError } from '../shared/errors.ts'
import { attachmentName } from '../shared/attachments.ts'
import { messagePreview, prepareMessage, readAttachmentText } from './attachments.ts'
import type { TextElement } from './attachments.ts'
import { CodexRequestError } from './codex.ts'
import type { Codex } from './codex.ts'

interface CodexItem {
  id: string
  type: string
  text?: string
  content?: { type: string; text?: string; text_elements?: TextElement[] }[]
}

interface CodexTurn {
  id: string
  status: Turn['status']
  items: CodexItem[]
  error?: { message: string } | null
}

function chatMessage(item: CodexItem, uploadDir: string): Message | undefined {
  if (item.type === 'agentMessage') {
    return { id: item.id, role: 'assistant', text: item.text ?? '' }
  }
  if (item.type === 'userMessage') {
    const parts = (item.content ?? []).filter((part) => part.type === 'text').map((part) =>
      readAttachmentText(part.text ?? '', part.text_elements, uploadDir),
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

function threadSummary({ id, name, preview, cwd, updatedAt }: Thread, uploadDir: string): Thread {
  return { id, name, preview: messagePreview(preview, uploadDir), cwd, updatedAt }
}

function chatTurn(turn: CodexTurn, uploadDir: string): Turn {
  return {
    id: turn.id,
    status: turn.status,
    messages: turn.items.flatMap((item) => chatMessage(item, uploadDir) ?? []),
    error: turn.error?.message,
  }
}

export function conversations(codex: Codex, uploadDir: string) {
  const runtimes = new Map<string, LiveThread>()
  const subscribers = new Set<(threadId: string) => void>()
  const threadChanges = new Set<(threadId: string, action: ThreadAction) => void>()
  const approvals = new Map<string, { id: string | number; threadId: string }>()
  const starting = new Set<string>()
  const changing = new Set<string>()
  // The first turn can be live before Codex exposes it through stored history.
  const freshThreads = new Map<string, Thread>()
  const managed = new Map<string, string>()
  let revision = 0
  const options = { sandbox: 'workspace-write', approvalPolicy: 'on-request' }
  const changeNotifications = new Map<string, ThreadAction>([
    ['thread/archived', 'archive'],
    ['thread/unarchived', 'unarchive'],
    ['thread/deleted', 'delete'],
  ])
  const supportedApprovals = new Map<string, Pick<Approval, 'kind' | 'title'>>([
    ['item/commandExecution/requestApproval', { kind: 'runCommand', title: 'Run a command' }],
    ['item/fileChange/requestApproval', { kind: 'changeFiles', title: 'Change files' }],
  ])

  function live(threadId: string): LiveThread {
    return runtimes.get(threadId) ?? { approvals: [], revision: 0 }
  }

  function update(threadId: string, state: Omit<LiveThread, 'revision'>) {
    runtimes.set(threadId, { ...state, revision: ++revision })
    for (const notify of subscribers) notify(threadId)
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

  function removeApproval(threadId: string, requestId: string | number) {
    const key = JSON.stringify(requestId)
    approvals.delete(key)
    const state = live(threadId)
    update(threadId, { ...state, approvals: state.approvals.filter((item) => item.id !== key) })
  }

  codex.listeners.add(({ method, params, id }) => {
    const event = params as {
      threadId?: string
      turnId?: string
      turn: CodexTurn
      item: CodexItem
      itemId: string
      delta: string
      requestId: number | string
      reason?: string
      command?: string
    } | undefined
    const threadId = event?.threadId
    if (id !== undefined && method) {
      const action = supportedApprovals.get(method)
      if (action && threadId && managed.has(threadId) && event) {
        const key = JSON.stringify(id)
        const state = live(threadId)
        const approval: Approval = { id: key, ...action, reason: event.reason, command: event.command }
        approvals.set(key, { id, threadId })
        update(threadId, { ...state, approvals: [...state.approvals, approval] })
      } else {
        codex.reply({ id, error: { code: -32601, message: 'This request is unavailable in codex-inbox' } })
      }
      return
    }
    if (!threadId || !event) return
    const change = method ? changeNotifications.get(method) : undefined
    if (change) {
      if (change !== 'unarchive') {
        for (const approval of live(threadId).approvals) approvals.delete(approval.id)
        runtimes.delete(threadId)
        freshThreads.delete(threadId)
        managed.delete(threadId)
      }
      for (const notify of threadChanges) notify(threadId, change)
      return
    }
    if (!managed.has(threadId)) return
    switch (method) {
      case 'turn/started':
        update(threadId, { ...live(threadId), turn: chatTurn(event.turn, uploadDir) })
        break
      case 'turn/completed': {
        freshThreads.delete(threadId)
        const state = live(threadId)
        const turn = chatTurn(event.turn, uploadDir)
        const messages = new Map(state.turn?.id === turn.id ? state.turn.messages.map((message) => [message.id, message]) : [])
        for (const message of turn.messages) messages.set(message.id, message)
        for (const approval of state.approvals) approvals.delete(approval.id)
        update(threadId, {
          turn: {
            ...turn,
            messages: Array.from(messages.values(), (message) =>
              message.streaming ? { ...message, streaming: false } : message,
            ),
          },
          approvals: [],
        })
        break
      }
      case 'item/completed': {
        const message = chatMessage(event.item, uploadDir)
        if (message && event.turnId) updateMessage(threadId, event.turnId, message)
        break
      }
      case 'item/agentMessage/delta':
        if (event.turnId) {
          updateMessage(threadId, event.turnId, { id: event.itemId, role: 'assistant', text: event.delta }, true)
        }
        break
      case 'serverRequest/resolved':
        removeApproval(threadId, event.requestId)
        break
      case 'thread/status/changed':
      case 'thread/name/updated':
        for (const notify of subscribers) notify(threadId)
        break
    }
  })

  async function read(workspace: string, threadId: string) {
    const { thread } = await codex.request<{ thread: Thread }>('thread/read', { threadId })
    if (thread.cwd !== workspace) throw new AppError('wrongWorkspace', 502)
    return threadSummary(thread, uploadDir)
  }

  async function isArchived(workspace: string, threadId: string) {
    const { data } = await codex.request<Page<Thread>>('thread/list', {
      cwd: workspace, includedThreadIds: [threadId], modelProviders: [], archived: true, limit: 1,
    })
    return data.some((thread) => thread.id === threadId)
  }

  async function send(workspace: string, threadId: string | undefined, text: string, files: readonly File[] = []) {
    const resume = Boolean(threadId)
    const thread = threadId
      ? await read(workspace, threadId)
      : (await codex.request<{ thread: Thread }>('thread/start', { ...options, cwd: workspace })).thread
    threadId = thread.id
    if (changing.has(threadId)) throw new AppError('threadChanging')
    if (starting.has(threadId) || live(threadId).turn?.status === 'inProgress') {
      throw new AppError('replyRunning', 502)
    }

    const summary = threadSummary(thread, uploadDir)
    if (!resume) {
      summary.preview = text || files.map((file) => attachmentName(file.name)).join(', ')
      freshThreads.set(threadId, summary)
    }
    starting.add(threadId)
    managed.set(threadId, workspace)
    try {
      if (resume) await codex.request('thread/resume', { ...options, cwd: workspace, threadId, excludeTurns: true })
      const { input, discard } = await prepareMessage(uploadDir, text, files)
      const { turn } = await codex.request<{ turn: CodexTurn }>('turn/start', {
        threadId,
        input,
      }).catch(async (error: unknown) => {
        // A timeout or transport failure may occur after Codex accepted the turn.
        if (error instanceof CodexRequestError) await discard?.().catch(() => {})
        throw error
      })
      const existing = live(threadId)
      if (existing.turn?.id !== turn.id) update(threadId, { ...existing, turn: chatTurn(turn, uploadDir) })
      return { thread: summary, live: live(threadId) }
    } catch (error) {
      if (!resume) freshThreads.delete(threadId)
      throw error
    } finally {
      starting.delete(threadId)
    }
  }

  return {
    live,
    subscribers,
    threadChanges,
    workspaceFor: (threadId: string) => managed.get(threadId),
    async list(workspace: string, cursor?: string, archived = false) {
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
    async history(workspace: string, threadId: string, cursor?: string) {
      const fresh = freshThreads.get(threadId)
      if (fresh?.cwd === workspace && !cursor) {
        return { thread: fresh, turns: [], nextCursor: null, live: live(threadId), archived: false }
      }

      const thread = await read(workspace, threadId)
      const historyPage = codex.request<Page<CodexTurn>>('thread/turns/list', {
        threadId, cursor, itemsView: 'full', sortDirection: 'desc', limit: 25,
      }).catch(async (error: unknown) => {
        if (cursor || !(error instanceof Error) || !error.message.includes('list_turns is not supported')) {
          throw error
        }
        const stored = await codex.request<{ thread: { turns: CodexTurn[] } }>('thread/read', {
          threadId, includeTurns: true,
        })
        return { data: stored.thread.turns.toReversed(), nextCursor: null }
      })
      const [page, archived] = await Promise.all([historyPage, isArchived(workspace, threadId)])
      return { thread, turns: page.data.map((turn) => chatTurn(turn, uploadDir)), nextCursor: page.nextCursor, live: live(threadId), archived }
    },
    send,
    async interrupt(workspace: string, threadId: string) {
      if (managed.get(threadId) !== workspace) return
      const turn = live(threadId).turn
      if (turn?.status === 'inProgress') {
        await codex.request('turn/interrupt', { threadId, turnId: turn.id })
      }
    },
    async rename(workspace: string, threadId: string, name: string) {
      await read(workspace, threadId)
      await codex.request('thread/name/set', { threadId, name })
    },
    async changeThread(workspace: string, threadId: string, action: ThreadAction) {
      if (starting.has(threadId) || live(threadId).turn?.status === 'inProgress') throw new AppError('replyRunning')
      if (changing.has(threadId)) throw new AppError('threadChanging')
      changing.add(threadId)
      try {
        await read(workspace, threadId)
        await codex.request(`thread/${action}`, { threadId })
      } finally {
        changing.delete(threadId)
      }
    },
    decide(workspace: string, threadId: string, key: string, accept: boolean) {
      const approval = approvals.get(key)
      if (managed.get(threadId) !== workspace || !approval || approval.threadId !== threadId) throw new AppError('approvalResolved', 502)
      codex.reply({ id: approval.id, result: { decision: accept ? 'accept' : 'decline' } })
      removeApproval(threadId, approval.id)
    },
  }
}
