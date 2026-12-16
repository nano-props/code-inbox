import { createHash } from 'node:crypto'
import type { SessionUpdate, ToolCall, ToolCallUpdate } from '@agentclientprotocol/sdk/unstable'
import { appendSummary, mergeActivity } from '#/server/threads/turn-activity.ts'
import { readAgentAttachmentText } from '#/server/threads/message-attachments.ts'
import type { ActivityItem, FileChange, Message, Turn } from '#/shared/threads.ts'

type TextRole = 'user' | 'assistant'
type ToolUpdate = ToolCall | ToolCallUpdate

const kindFor = {
  read: 'read', edit: 'files', delete: 'files', move: 'files', search: 'search',
  execute: 'command', fetch: 'webSearch',
} as const

export function toolActivity(update: ToolUpdate, previous?: ActivityItem): Exclude<ActivityItem, { kind: 'summary' }> {
  const earlier = previous?.kind === 'summary' ? undefined : previous
  const kind = update.kind && Object.hasOwn(kindFor, update.kind)
    ? kindFor[update.kind as keyof typeof kindFor] : earlier?.kind ?? 'tool'
  const changes = update.content?.flatMap((item): FileChange[] => item.type === 'diff' ? [{
    path: item.path, kind: update.kind === 'delete' ? 'delete' : item.oldText == null ? 'add' : 'update',
  }] : [])
  const raw = update.rawInput
  const command = raw && typeof raw === 'object' && 'command' in raw && typeof raw.command === 'string' ? raw.command : undefined
  return {
    id: update.toolCallId,
    kind,
    status: update.status === 'pending' || update.status === 'in_progress'
      ? 'inProgress' : update.status ?? earlier?.status ?? 'inProgress',
    label: update.title ?? earlier?.label,
    details: changes?.length
      ? { type: 'files', changes, total: changes.length }
      : command ? { type: 'command', command } : earlier?.details,
  }
}

export function createAcpTurn(id: string, uploadDir: string, user?: Message) {
  const messages: Message[] = user ? [user] : []
  let activity: Turn['activity']
  let lastRole: TextRole | undefined
  let userMessageId: string | undefined
  const startedAt = user ? Date.now() : undefined

  function appendMessage(role: TextRole, text: string, messageId?: string | null) {
    const messageKey = messageId ? role + ':' + messageId : undefined
    const existing = messageKey
      ? messages.find((message) => message.id === messageKey)
      : lastRole === role ? messages.at(-1) : undefined
    if (existing) existing.text += text
    else messages.push({ id: messageKey ?? id + ':' + messages.length, role, text })
    lastRole = role
  }

  function apply(update: SessionUpdate) {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        userMessageId ??= update.messageId ?? undefined
        // During a live turn we already have the submitted user message.
        if (!user && update.content.type === 'text') appendMessage('user', update.content.text, update.messageId)
        break
      case 'agent_message_chunk':
        if (update.content.type === 'text') appendMessage('assistant', update.content.text, update.messageId)
        break
      case 'agent_thought_chunk':
        if (update.content.type === 'text') {
          activity = appendSummary(activity, update.messageId ?? id + ':thought', 0, update.content.text)
        }
        break
      case 'tool_call':
      case 'tool_call_update': {
        const earlier = activity?.items.find(({ id }) => id === update.toolCallId)
        activity = mergeActivity(activity, { items: [toolActivity(update, earlier)] })
        break
      }
      case 'plan':
        activity = mergeActivity(activity, { items: [], plan: {
          steps: update.entries.map(({ content, status }) => ({ step: content, status: status === 'in_progress' ? 'inProgress' : status })),
        } })
        break
    }
  }

  function snapshot(status: Turn['status'], error?: string): Turn {
    return {
      id, status, startedAt, error,
      messages: messages.map((message) => ({
        ...message,
        ...(message.role === 'user' && !user ? readAgentAttachmentText(message.text, uploadDir) : {}),
        ...(message.role === 'assistant' && status === 'inProgress' ? { streaming: true } : {}),
      })),
      ...(activity && { activity: status === 'inProgress' ? activity : {
        ...activity,
        items: activity.items.map((item) => item.kind !== 'summary' && item.status === 'inProgress' && status !== 'recorded'
          ? { ...item, status: status === 'completed' ? 'completed' : 'failed' } : item),
      } }),
    }
  }

  return {
    id, apply, snapshot,
    get userMessageId() { return userMessageId },
    linkUserMessage(messageId: string) { userMessageId ??= messageId },
  }
}

function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function exchangeKey({ messages }: Turn) {
  return fingerprint(messages.map(({ role, text, attachments }) => [role, text, attachments ?? []]))
}

export function replayAcpHistory(uploadDir: string) {
  const turns: Turn[] = []
  const occurrences = new Map<string, number>()
  let turn: ReturnType<typeof createAcpTurn> | undefined
  let receivingUser = false

  function apply(update: SessionUpdate) {
    if (update.sessionUpdate === 'user_message_chunk') {
      if (!receivingUser || (update.messageId && turn?.userMessageId && update.messageId !== turn.userMessageId)) {
        finishTurn()
        turn = createAcpTurn('replay-' + turns.length, uploadDir)
      }
      receivingUser = true
    } else if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk'
      || update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      receivingUser = false
    }
    turn?.apply(update)
  }

  function finishTurn() {
    if (!turn) return
    const snapshot = turn.snapshot('recorded')
    const userMessageId = turn.userMessageId
    const key = userMessageId ? 'user:' + userMessageId : 'exchange:' + exchangeKey(snapshot)
    const occurrence = (occurrences.get(key) ?? 0) + 1
    occurrences.set(key, occurrence)
    turns.push({ ...snapshot, id: 'acp-history:' + key + ':' + occurrence })
    turn = undefined
  }

  return {
    apply,
    read() {
      finishTurn()
      return turns
    },
  }
}
