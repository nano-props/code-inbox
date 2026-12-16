import { afterEach, expect, jest, test } from 'bun:test'
import { mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAcpBackend } from '#/server/threads/acp/acp-backend.ts'
import { createThreadService } from '#/server/threads/thread-service.ts'
import { openAttachmentStore } from '#/server/threads/message-attachments.ts'
import { replayAcpHistory } from '#/server/threads/acp/acp-turn.ts'
import { devinUserMessageIdFromMeta } from '#/server/startup/agent-quirks.ts'

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => {
  const dispose = cleanup
  cleanup = undefined
  await dispose?.()
})

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'inbox-acp-test-'))
  let stopAgent: (() => Promise<void>) | undefined
  cleanup = async () => {
    try {
      await stopAgent?.()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
  const workspace = await realpath(directory)
  const executable = join(workspace, 'agent.ts')
  const deletionFile = join(workspace, 'deleted')
  await writeFile(executable, `#!${process.execPath}
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'

const sessions = new Set(['external'])
const pending = new Map()
const prompts = new Map()
const followups = new Set()
const devinPrompts = new Set()
const repeatedPrompts = new Map()
const permissionReplies = new Map()
let nextSessionId = 0
let ignoredCancel = false
function send(fields) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...fields }) + '\\n')
}
function replay(sessionId, role, text, messageId) {
  send({ method: 'session/update', params: { sessionId, update: {
    sessionUpdate: role + '_message_chunk', content: { type: 'text', text }, messageId,
  } } })
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (permissionReplies.has(id)) {
    permissionReplies.get(id)(result.outcome)
    permissionReplies.delete(id)
    continue
  }
  const respond = (result) => send({ id, result })
  const sessionId = params.sessionId
  switch (method) {
    case 'initialize':
      respond({ protocolVersion: 1, agentCapabilities: {
        loadSession: !existsSync('no-load'),
        sessionCapabilities: { ...(existsSync('no-list') ? {} : { list: {} }), delete: {} },
      } })
      break
    case 'session/new': {
      const newId = 'fixture-' + ++nextSessionId
      sessions.add(newId)
      respond({ sessionId: newId })
      break
    }
    case 'session/list': {
      const nativeRows = (ids) => ids.map((sessionId) => ({ cwd: process.cwd(), sessionId }))
      if (existsSync('paged')) {
        if (!params.cursor) respond({ sessions: nativeRows(['external']), nextCursor: 'hidden' })
        else if (params.cursor === 'hidden') respond({ sessions: nativeRows(['child']), nextCursor: 'older' })
        else if (params.cursor === 'older') respond({ sessions: nativeRows(['older']), nextCursor: 'empty' })
        else respond({ sessions: [] })
        break
      }
      if (params.cursor === 'empty') {
        respond({ sessions: [] })
        break
      }
      if (existsSync('many')) {
        Array.from({ length: 128 }, (_, index) => sessions.add('cached-' + index))
      }
      respond({ sessions: [...sessions].filter((session) => session !== 'external' || !existsSync('deleted'))
        .map((sessionId) => ({
          cwd: process.cwd(), sessionId, updatedAt: existsSync('edited') ? '2026-02-01T00:00:00Z' : '2026-01-01T00:00:00Z',
        })), nextCursor: 'empty' })
      break
    }
    case 'session/load':
      if (!sessions.has(sessionId) || (sessionId === 'external' && existsSync('missing'))) {
        send({ id, error: { code: -32002, message: 'Session missing' } })
        break
      }
      if (existsSync('load-error')) {
        send({ id, error: { code: -32603, message: 'History is temporarily unavailable' } })
        break
      }
      if (existsSync('invalid-load')) {
        send({ id, error: { code: -32602, message: 'Invalid params: session not found: other-session' } })
        break
      }
      if (existsSync('missing-opencode')) {
        send({ id, error: { code: -32602, message: 'Invalid params: session not found: ' + sessionId } })
        break
      }
      if (sessionId === 'external') {
        replay(sessionId, 'user', existsSync('replacement') ? 'Reloaded message' : 'Original message')
        replay(sessionId, 'agent', 'Original response')
        if (existsSync('long-history')) {
          for (let turn = 2; turn <= 12; turn++) {
            replay(sessionId, 'user', 'Message ' + turn)
            replay(sessionId, 'agent', 'Reply ' + turn)
          }
        }
      }
      if (prompts.has(sessionId)) {
        const text = prompts.get(sessionId)
        replay(sessionId, 'user', text, text === 'normalized' ? 'normalized-user' : undefined)
        if (text === 'normalized' && !existsSync('omit-reply')) {
          replay(sessionId, 'agent', existsSync('short-reply') ? 'Streamed' : 'Canonical reply')
        }
      }
      if (devinPrompts.has(sessionId)) {
        send({ method: 'session/update', params: { sessionId, update: {
          sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'devin' },
          _meta: { 'cognition.ai/clientMessageId': 'devin-user' },
        } } })
        replay(sessionId, 'agent', 'Devin reply')
      }
      if (followups.has(sessionId) && !existsSync('omit-reply')) {
        replay(sessionId, 'user', 'follow-up', 'follow-up-user')
        replay(sessionId, 'agent', 'Follow-up reply')
      }
      for (let number = 1; number <= (repeatedPrompts.get(sessionId) ?? 0); number++) {
        if (!existsSync('replay-prompt-' + number)) continue
        const messageId = existsSync('repeat-ids') ? 'agent-input-' + number : undefined
        replay(sessionId, 'user', 'identical prompt', messageId)
        replay(sessionId, 'agent', 'Stored answer ' + number)
      }
      respond({})
      break
    case 'session/delete':
      sessions.delete(sessionId)
      respond({})
      break
    case 'session/prompt': {
      const text = params.prompt[0].text
      if (text.startsWith('reject')) {
        send({ id, error: { code: -32602, message: 'The prompt was rejected' } })
      } else if (text === 'internal-error') {
        send({ id, error: { code: -32603, message: 'The outcome is unknown' } })
      } else if (text === 'repeat') {
        respond({ stopReason: 'cancelled' })
      } else if (text === 'normalized') {
        prompts.set(sessionId, text)
        replay(sessionId, 'user', text, 'normalized-user')
        replay(sessionId, 'agent', 'Streamed reply')
        respond({ stopReason: 'end_turn' })
      } else if (text === 'devin') {
        devinPrompts.add(sessionId)
        replay(sessionId, 'agent', 'Devin reply')
        respond({ stopReason: 'end_turn', _meta: { 'cognition.ai/userMessageId': 'devin-user' } })
      } else if (text === 'follow-up') {
        followups.add(sessionId)
        replay(sessionId, 'user', text, 'follow-up-user')
        respond({ stopReason: 'end_turn' })
      } else if (text === 'identical prompt') {
        const number = (repeatedPrompts.get(sessionId) ?? 0) + 1
        repeatedPrompts.set(sessionId, number)
        if (existsSync('repeat-ids')) replay(sessionId, 'user', text, 'agent-input-' + number)
        replay(sessionId, 'agent', 'Streamed answer ' + number)
        respond({ stopReason: 'end_turn' })
      } else if (text === 'permission') {
        const requestId = 'permission-' + sessionId
        permissionReplies.set(requestId, (outcome) => {
          replay(sessionId, 'agent', outcome.outcome === 'selected' ? outcome.optionId : 'cancelled')
          respond({ stopReason: 'end_turn' })
        })
        send({ id: requestId, method: 'session/request_permission', params: {
          sessionId, toolCall: { toolCallId: 'read', kind: 'read', title: 'Read notes' },
          options: [
            { optionId: 'always-allow', kind: 'allow_always', name: 'Always allow' },
            { optionId: 'always-reject', kind: 'reject_always', name: 'Always reject' },
          ],
        } })
      } else if (text === 'hold') {
        pending.set(sessionId, respond)
      } else {
        prompts.set(sessionId, text)
        respond({ stopReason: text })
      }
      break
    }
    case 'session/cancel':
      if (!ignoredCancel && existsSync('ignore-first-cancel')) {
        ignoredCancel = true
        break
      }
      pending.get(sessionId)?.({ stopReason: 'cancelled' })
      pending.delete(sessionId)
      break
  }
}
`, { mode: 0o700 })
  const storage = await openAttachmentStore(join(workspace, 'uploads'), 8192)
  const backend = createAcpBackend({
    backend: 'opencode', executable, cwd: workspace, uploadDir: storage.directory,
    includeSession: ({ sessionId }) => sessionId !== 'child',
    userMessageIdFromMeta: devinUserMessageIdFromMeta,
  })
  stopAgent = backend.stop
  const service = createThreadService(backend, storage)
  return { service, workspace, deletionFile }
}

test('ACP explicitly rejected prompts settle the receipt as rejected and release their attachments and new session', async () => {
  const { service, workspace } = await fixture()
  const files = [new File(['fixture'], 'upload.txt')]
  for (const receipt of ['first', 'second']) {
    await expect(service.sendMessage(workspace, undefined, 'reject', files, {}, receipt)).rejects.toThrow('The prompt was rejected')
    await expect(service.messageReceipt(workspace, receipt)).rejects.toThrow('The prompt was rejected')
  }
  expect((await service.listThreads(workspace)).data.map(({ id }) => id)).toEqual(['external'])
})

test('ACP exposes a cancellable dispatch while leaving its receipt pending', async () => {
  const { service, workspace } = await fixture()
  const dispatch = Promise.withResolvers<{ threadId: string; turnId: string }>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type !== 'live') return
    const pending = service.live(event.threadId).pendingTurn
    if (pending?.receiptId === 'waiting') {
      dispatch.resolve({ threadId: event.threadId, turnId: pending.id })
    }
  })
  let settled = false
  const sending = service.sendMessage(workspace, undefined, 'hold', [], {}, 'waiting').finally(() => { settled = true })
  const { threadId: thread, turnId } = await dispatch.promise
  expect(settled).toBe(false)
  expect(service.live(thread).turn).toBeUndefined()
  expect(await service.messageReceipt(workspace, 'waiting')).toEqual({
    status: 'pending',
    snapshot: { threadId: thread, live: service.live(thread) },
  })
  expect(service.live(thread).pendingTurn?.id).toBe(turnId)
  const reconnected = Promise.withResolvers<string>()
  const stopReplay = service.subscribe(workspace, (event) => {
    if (event.type === 'live') reconnected.resolve(event.threadId)
  })
  expect(await reconnected.promise).toBe(thread)
  stopReplay()
  await service.interruptThread(workspace, thread, turnId)
  expect((await sending).live.turn?.status).toBe('interrupted')
  unsubscribe()
})

test('a withdrawn ACP prompt clears the live stop state before its receipt settles', async () => {
  const { service, workspace } = await fixture()
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof service.messageReceipt>>>()
  let threadId: string | undefined
  let dispatchRevision = 0
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type !== 'live') return
    const state = service.live(event.threadId)
    if (state.pendingTurn) {
      threadId = event.threadId
      dispatchRevision = state.revision
    } else if (threadId === event.threadId) lookup.resolve(service.messageReceipt(workspace, 'withdrawn'))
  })
  try {
    const sending = service.sendMessage(workspace, undefined, 'reject', [], {}, 'withdrawn')
    void sending.catch(lookup.reject)
    const snapshot = await lookup.promise
    expect(snapshot).toMatchObject({
      status: 'pending', snapshot: { threadId, live: { revision: dispatchRevision + 1 } },
    })
    expect('status' in snapshot && snapshot.snapshot?.live.pendingTurn).toBeUndefined()
    await expect(sending).rejects.toThrow('The prompt was rejected')
  } finally {
    unsubscribe()
  }
})

test('a rejected ACP follow-up preserves the previous turn absent from replay', async () => {
  const { service, workspace } = await fixture()
  const threadId = 'external'
  const dispatched = Promise.withResolvers<ReturnType<typeof service.live>>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type !== 'live' || event.threadId !== threadId) return
    const state = service.live(threadId)
    if (state.pendingTurn?.receiptId === 'rejected') dispatched.resolve(state)
  })
  try {
    const { turnId } = await service.sendMessage(workspace, threadId, 'repeat', [], {}, 'original')
    await expect(service.sendMessage(workspace, threadId, 'reject', [], {}, 'rejected'))
      .rejects.toThrow('The prompt was rejected')
    expect(await dispatched.promise).toMatchObject({
      turn: { id: turnId, status: 'interrupted' }, pendingTurn: { receiptId: 'rejected' },
    })

    const history = await service.getThreadHistory(workspace, threadId)
    expect(history.live.pendingTurn).toBeUndefined()
    expect(history.live.turn).toMatchObject({ id: turnId, status: 'interrupted', messages: [{ text: 'repeat' }] })
    expect(history.turns.map(({ messages }) => messages[0]?.text)).toEqual(['Original message'])
  } finally {
    unsubscribe()
  }
})

test('ACP keeps an unknown receipt without locking the session after a prompt error', async () => {
  const { service, workspace } = await fixture()
  await expect(service.sendMessage(workspace, 'external', 'internal-error', [], {}, 'first'))
    .rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  const sent = await service.sendMessage(workspace, 'external', 'end_turn', [], {}, 'second')
  expect(sent.live.turnReceiptId).toBe('second')
  await expect(service.messageReceipt(workspace, 'first')).rejects.toMatchObject({ code: 'messageReceiptUnverifiable' })
})

test('ACP reports an ignored stop and still accepts a later cancellation', async () => {
  const { service, workspace } = await fixture()
  await writeFile(join(workspace, 'ignore-first-cancel'), '')
  const dispatch = Promise.withResolvers<{ threadId: string; turnId: string }>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type !== 'live') return
    const pending = service.live(event.threadId).pendingTurn
    if (pending) dispatch.resolve({ threadId: event.threadId, turnId: pending.id })
  })
  try {
    const sending = service.sendMessage(workspace, undefined, 'hold', [], {}, 'waiting')
    // Keep fixture shutdown from reporting an extra rejection if an assertion fails first.
    void sending.catch(() => {})
    const { threadId, turnId } = await dispatch.promise
    await expect(service.interruptThread(workspace, threadId, 'previous-turn')).resolves.toBeUndefined()
    jest.useFakeTimers()
    try {
      const startedAt = Date.now()
      const stopping = service.interruptThread(workspace, threadId, turnId)
      jest.advanceTimersToNextTimer()
      await expect(stopping).rejects.toMatchObject({ code: 'stopUnconfirmed' })
      expect(Date.now() - startedAt).toBe(5_000)
    } finally {
      jest.useRealTimers()
    }
    expect(service.live(threadId).pendingTurn?.id).toBe(turnId)
    await expect(service.sendMessage(workspace, threadId, 'next', [], {}, 'next')).rejects.toMatchObject({ code: 'replyRunning' })
    await service.interruptThread(workspace, threadId, turnId)
    expect((await sending).live.turn?.status).toBe('interrupted')
  } finally {
    unsubscribe()
  }
})

test('ACP gives each live turn its own identity even when the agent omits a cancelled turn from replay', async () => {
  const { service, workspace } = await fixture()
  const dispatch = Promise.withResolvers<string>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type !== 'live') return
    const pending = service.live(event.threadId).pendingTurn
    if (pending?.receiptId === 'cancelled') dispatch.resolve(pending.id)
  })
  const sending = service.sendMessage(workspace, 'external', 'hold', [], {}, 'cancelled')
  await service.interruptThread(workspace, 'external', await dispatch.promise)
  const cancelled = await sending
  unsubscribe()
  await writeFile(join(workspace, 'edited'), '')
  const afterCancel = await service.getThreadHistory(workspace, 'external')
  expect(afterCancel.turns).toHaveLength(1)
  expect(afterCancel.live.turn).toMatchObject({ id: cancelled.turnId, status: 'interrupted', messages: [{ text: 'hold' }] })

  const sent = await service.sendMessage(workspace, 'external', 'end_turn', [], {}, 'next')
  expect(sent.turnId).not.toBe(cancelled.turnId)
  expect(sent.live.turnReceiptId).toBe('next')
})

test('ACP keeps locally started sessions usable when the agent cannot list or load sessions', async () => {
  const { service, workspace } = await fixture()
  await writeFile(join(workspace, 'no-list'), '')
  await writeFile(join(workspace, 'no-load'), '')
  expect(await service.listThreads(workspace)).toMatchObject({ data: [], canList: false })
  const { thread } = await service.sendMessage(workspace, undefined, 'end_turn')
  expect((await service.listThreads(workspace)).data.map(({ id }) => id)).toEqual([thread.id])
  expect((await service.getThreadHistory(workspace, thread.id)).turns).toHaveLength(1)
  expect((await service.sendMessage(workspace, thread.id, 'end_turn')).live.turn?.status).toBe('completed')
})

test('ACP replaces the completed live view with the history supplied by the agent', async () => {
  const { service, workspace } = await fixture()
  const completed = Promise.withResolvers<void>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type === 'live' && service.live(event.threadId).turn?.status === 'completed') completed.resolve()
  })
  const { thread, turnId } = await service.sendMessage(workspace, undefined, 'normalized', [], {}, 'original')
  await completed.promise
  unsubscribe()
  expect(service.live(thread.id)).toMatchObject({
    turnIsTransient: true, turn: { id: turnId, status: 'completed' },
  })

  const history = await service.getThreadHistory(workspace, thread.id)
  expect(history.turns).toHaveLength(1)
  expect(history.turns[0]).toMatchObject({ status: 'recorded', messages: [{ text: 'normalized' }, { text: 'Canonical reply' }] })
  expect(history.turns[0]?.id).not.toBe(turnId)
  expect(history.live).toMatchObject({ storedTurnId: turnId, turnReceiptId: 'original' })
  expect(service.live(thread.id).turn).toBeUndefined()
  expect(await service.messageReceipt(workspace, 'original')).toMatchObject({ turnId })
})

test('ACP links a reply to its replay through message IDs read from _meta', async () => {
  const { service, workspace } = await fixture()
  const completed = Promise.withResolvers<void>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type === 'live' && service.live(event.threadId).turn?.status === 'completed') completed.resolve()
  })
  const { thread, turnId } = await service.sendMessage(workspace, undefined, 'devin', [], {}, 'devin-receipt')
  await completed.promise
  unsubscribe()
  expect(service.live(thread.id).turn?.unlinkedPreview).toBeUndefined()

  const history = await service.getThreadHistory(workspace, thread.id)
  expect(history.turns).toHaveLength(1)
  expect(history.turns[0]).toMatchObject({ messages: [{ id: 'user:devin-user', text: 'devin' }, { text: 'Devin reply' }] })
  expect(history.replays).toEqual([{ turnId, rowId: history.turns[0].id, complete: true }])
  expect(history.live).toMatchObject({ storedTurnId: turnId })
  expect(history.live.turn).toBeUndefined()
})

test.each([['new session', undefined], ['existing session', 'external']] as const)('ACP preserves a cancelled turn absent from replay (%s)', async (_label, session) => {
  const { service, workspace } = await fixture()
  const cancelled = await service.sendMessage(workspace, session, 'repeat')
  expect(cancelled.live.turn?.status).toBe('interrupted')
  const history = await service.getThreadHistory(workspace, cancelled.thread.id)
  expect(history.turns.map(({ messages }) => messages[0]?.text)).toEqual(session ? ['Original message'] : [])
  expect(history.live.turn).toMatchObject({ id: cancelled.turnId, status: 'interrupted', messages: [{ text: 'repeat' }] })
})

test('ACP replay IDs for different replies survive omission of an earlier identical prompt', () => {
  const read = (...replies: string[]) => {
    const replay = replayAcpHistory('')
    for (const text of replies) {
      replay.apply({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'repeat' } })
      replay.apply({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
    }
    return replay.read().map(({ id }) => id)
  }
  const [first, second] = read('First reply', 'Second reply')
  expect(first).not.toBe(second)
  expect(read('Second reply')).toEqual([second])
})

test('ACP sends the exact approval option selected and leaves the request open for invalid choices', async () => {
  const { service, workspace } = await fixture()
  const options = [
    { id: 'always-allow', kind: 'allow_always', label: 'Always allow' },
    { id: 'always-reject', kind: 'reject_always', label: 'Always reject' },
  ] as const
  for (const option of options) {
    const completed = Promise.withResolvers<string | undefined>()
    const unsubscribe = service.subscribe(workspace, (event) => {
      if (event.type !== 'live') return
      const turn = service.live(event.threadId).turn
      if (turn?.status === 'completed') completed.resolve(turn.messages.at(-1)?.text)
    })
    const { thread } = await service.sendMessage(workspace, undefined, 'permission')
    const approval = service.live(thread.id).approvals[0]!
    expect(approval.options).toEqual(options)
    expect(() => service.decideApproval(workspace, thread.id, approval.id, 'unknown')).toThrow('Invalid approval decision')
    expect(service.live(thread.id).approvals).toHaveLength(1)
    service.decideApproval(workspace, thread.id, approval.id, option.id)
    expect(await completed.promise).toBe(option.id)
    unsubscribe()
  }
})

test('ACP marks native sessions without load support and can still delete them', async () => {
  const { service, workspace } = await fixture()
  await writeFile(join(workspace, 'no-load'), '')
  expect((await service.listThreads(workspace)).data[0]).toMatchObject({ id: 'external', canOpen: false })
  expect(await service.changeThread(workspace, 'external', 'delete')).toMatchObject({ action: 'delete' })
})

test('ACP refuses or stops for limits with distinct visible outcomes', async () => {
  const { service, workspace } = await fixture()
  for (const stopReason of ['refusal', 'max_tokens', 'max_turn_requests'] as const) {
    const result = await service.sendMessage(workspace, undefined, stopReason)
    expect(result.live.turn).toMatchObject({ status: 'failed', stopReason })
    const history = await service.getThreadHistory(workspace, result.thread.id)
    expect(history.live.turn).toMatchObject({ status: 'failed', stopReason, unlinkedPreview: true })
    expect(history.turns).toMatchObject([{ status: 'recorded', messages: [{ text: stopReason }] }])
  }
})

test('ACP keeps a live reply when replay only supplies its prompt', async () => {
  const { service, workspace } = await fixture()
  await writeFile(join(workspace, 'omit-reply'), '')
  const completed = Promise.withResolvers<void>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type === 'live' && service.live(event.threadId).turn?.status === 'completed') completed.resolve()
  })
  const { thread, turnId } = await service.sendMessage(workspace, undefined, 'normalized')
  await completed.promise
  unsubscribe()
  const history = await service.getThreadHistory(workspace, thread.id)
  expect(history.turns).toEqual([])
  expect(history.live.turn).toMatchObject({ id: turnId, status: 'completed', messages: [{ text: 'normalized' }, { text: 'Streamed reply' }] })

  await writeFile(join(workspace, 'short-reply'), '')
  await unlink(join(workspace, 'omit-reply'))
  const shortened = await service.getThreadHistory(workspace, thread.id)
  expect(shortened.live.turn?.messages.at(-1)?.text).toBe('Streamed reply')
  expect(shortened.replays?.[0]?.complete).toBe(false)

  await unlink(join(workspace, 'short-reply'))
  const replayed = await service.getThreadHistory(workspace, thread.id)
  expect(replayed.turns[0]?.messages).toMatchObject([{ text: 'normalized' }, { text: 'Canonical reply' }])
  expect(replayed.live.storedTurnId).toBe(turnId)
})

test('ACP keeps the previous replay association while a successor runs', async () => {
  const { service, workspace } = await fixture()
  const completed = Promise.withResolvers<void>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type === 'live' && service.live(event.threadId).turn?.status === 'completed') completed.resolve()
  })
  try {
    const { thread, turnId } = await service.sendMessage(workspace, undefined, 'normalized')
    await completed.promise
    await writeFile(join(workspace, 'omit-reply'), '')
    const next = await service.sendMessage(workspace, thread.id, 'permission')
    const history = await service.getThreadHistory(workspace, thread.id)
    expect(history.live.turn).toMatchObject({ id: next.turnId, status: 'inProgress' })
    expect(history.turns).toHaveLength(1)
    expect(history.replays).toEqual([{ turnId, rowId: history.turns[0].id, complete: false }])
    const approval = history.live.approvals[0]
    service.decideApproval(workspace, thread.id, approval.id, approval.options[0].id)
  } finally {
    unsubscribe()
  }
})

test('ACP keeps the previous replay identity when its answer arrives after the successor completes', async () => {
  const { service, workspace } = await fixture()
  await writeFile(join(workspace, 'omit-reply'), '')
  const completed = Promise.withResolvers<void>()
  const successorDone = Promise.withResolvers<void>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type !== 'live') return
    const state = service.live(event.threadId)
    if (state.turn?.status !== 'completed') return
    if (state.turnReceiptId === 'first') completed.resolve()
    if (state.turnReceiptId === 'successor') successorDone.resolve()
  })
  try {
    const first = await service.sendMessage(workspace, undefined, 'normalized', [], {}, 'first')
    await completed.promise
    const partial = await service.getThreadHistory(workspace, first.thread.id)
    const partialRow = partial.replays?.find(({ turnId }) => turnId === first.turnId)
    expect(partialRow).toMatchObject({ complete: false })

    const next = await service.sendMessage(workspace, first.thread.id, 'follow-up', [], {}, 'successor')
    await successorDone.promise
    await unlink(join(workspace, 'omit-reply'))
    const history = await service.getThreadHistory(workspace, first.thread.id)
    const [successor, previous] = history.turns
    expect(previous.messages.at(-1)?.text).toBe('Canonical reply')
    expect(partialRow?.rowId).toBe(previous.id)
    expect(history.replays).toEqual([
      { turnId: first.turnId, rowId: previous.id, complete: true },
      { turnId: next.turnId, rowId: successor.id, complete: true },
    ])
    expect(history.live.storedTurnId).toBe(next.turnId)
  } finally {
    unsubscribe()
  }
})

test.each([['without Agent IDs', false, 3], ['with Agent IDs', true, 2]] as const)('ACP replays identical prompts %s', async (_label, hasIds, count) => {
  const { service, workspace } = await fixture()
  if (hasIds) await writeFile(join(workspace, 'repeat-ids'), '')
  const completed = new Map(Array.from({ length: count }, (_, index) => [String(index), Promise.withResolvers<void>()]))
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type !== 'live') return
    const live = service.live(event.threadId)
    if (live.turn?.status === 'completed' && live.turnReceiptId) completed.get(live.turnReceiptId)?.resolve()
  })
  try {
    const turnIds: string[] = []
    let threadId: string | undefined
    for (const [receipt, done] of completed) {
      const sent = await service.sendMessage(workspace, threadId, 'identical prompt', [], {}, receipt)
      threadId = sent.thread.id
      turnIds.push(sent.turnId)
      await done.promise
    }
    if (!threadId) throw new Error('Expected a session')

    for (let index = 1; index < count; index++) await writeFile(join(workspace, 'replay-prompt-' + index), '')
    const partial = await service.getThreadHistory(workspace, threadId)
    if (hasIds) {
      expect(partial.replays).toEqual([{ turnId: turnIds[0], rowId: partial.turns[0].id, complete: true }])
    } else {
      expect(partial.replays).toBeUndefined()
    }
    expect(partial.live.turn).toMatchObject({
      id: turnIds.at(-1), messages: [{ text: 'identical prompt' }, { text: 'Streamed answer ' + count }],
    })

    await writeFile(join(workspace, 'replay-prompt-' + count), '')
    const full = await service.getThreadHistory(workspace, threadId)
    expect(full.turns.map(({ messages }) => messages.at(-1)?.text))
      .toEqual(Array.from({ length: count }, (_, index) => 'Stored answer ' + (count - index)))
    if (hasIds) {
      expect(full.replays).toEqual(turnIds.map((turnId, index) => ({ turnId, rowId: full.turns[count - index - 1].id, complete: true })))
      expect(full.live.storedTurnId).toBe(turnIds.at(-1))
    } else {
      expect(full.replays).toBeUndefined()
      expect(full.live.turn).toMatchObject({ id: turnIds.at(-1), unlinkedPreview: true })
    }
  } finally {
    unsubscribe()
  }
})

test('ACP keeps a known session open when the native list omits it', async () => {
  const { service, workspace, deletionFile } = await fixture()
  const { turnId } = await service.sendMessage(workspace, 'external', 'end_turn')
  await writeFile(deletionFile, '')
  expect((await service.listThreads(workspace)).data).toEqual([])
  const history = await service.getThreadHistory(workspace, 'external')
  expect(history.turns[0]).toMatchObject({ status: 'recorded', messages: [{ text: 'end_turn' }] })
  expect(history.live.turn).toMatchObject({ id: turnId, unlinkedPreview: true })
  expect(history.replays).toBeUndefined()
})

test.each(['missing', 'missing-opencode'])('ACP preserves the live reply on other load errors and clears it on %s', async (missing) => {
  const { service, workspace } = await fixture()
  const sent = await service.sendMessage(workspace, 'external', 'end_turn')
  const deleted: string[] = []
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type === 'threadPlacementChanged' && event.action === 'delete') deleted.push(event.threadId)
  })
  const loadError = join(workspace, 'load-error')
  await writeFile(loadError, '')
  await expect(service.getThreadHistory(workspace, 'external')).rejects.toThrow('History is temporarily unavailable')
  expect(service.live('external').turn?.id).toBe(sent.turnId)
  expect(deleted).toEqual([])
  await rm(loadError)

  const invalidLoad = join(workspace, 'invalid-load')
  await writeFile(invalidLoad, '')
  await expect(service.getThreadHistory(workspace, 'external')).rejects.toThrow('session not found: other-session')
  expect(service.live('external').turn?.id).toBe(sent.turnId)
  expect(deleted).toEqual([])
  await rm(invalidLoad)

  await writeFile(join(workspace, missing), '')
  await expect(service.getThreadHistory(workspace, 'external')).rejects.toMatchObject({ code: 'threadNotFound' })
  expect(service.live('external').turn).toBeUndefined()
  expect(deleted).toEqual(['external'])
  unsubscribe()
})

test('ACP pages through cached history and refreshes the latest page from the agent', async () => {
  const { service, workspace } = await fixture()
  await writeFile(join(workspace, 'long-history'), '')
  const latest = await service.getThreadHistory(workspace, 'external')
  expect(latest.turns.map(({ messages }) => messages[0]?.text))
    .toEqual(Array.from({ length: 10 }, (_, index) => 'Message ' + (12 - index)))
  expect(latest.nextCursor).toBe('2')

  const loadError = join(workspace, 'load-error')
  await writeFile(loadError, '')
  const older = await service.getThreadHistory(workspace, 'external', latest.nextCursor!)
  expect(older.turns.map(({ messages }) => messages[0]?.text)).toEqual(['Message 2', 'Original message'])
  expect(older.nextCursor).toBeNull()
  await expect(service.getThreadHistory(workspace, 'external')).rejects.toThrow('History is temporarily unavailable')

  await writeFile(join(workspace, 'replacement'), '')
  await rm(loadError)
  const refreshed = await service.getThreadHistory(workspace, 'external')
  expect(refreshed.turns).toEqual(latest.turns)
  expect(refreshed.nextCursor).toBe(latest.nextCursor)
  await writeFile(loadError, '')
  const refreshedOlder = await service.getThreadHistory(workspace, 'external', refreshed.nextCursor!)
  expect(refreshedOlder.turns.map(({ messages }) => messages[0]?.text)).toEqual(['Message 2', 'Reloaded message'])
})

test('ACP reloads native history after evicting an idle session', async () => {
  const { service, workspace } = await fixture()
  const read = (cursor?: string) => service.getThreadHistory(workspace, 'external', cursor)
  expect((await read()).turns[0]?.messages[0]?.text).toBe('Original message')
  await writeFile(join(workspace, 'many'), '')
  for (const { id } of (await service.listThreads(workspace)).data) {
    if (id !== 'external') await service.getThreadHistory(workspace, id)
  }
  await writeFile(join(workspace, 'replacement'), '')
  expect((await read('1')).turns[0]?.messages[0]?.text).toBe('Reloaded message')
})

test('ACP omits a native cursor when the next page has no visible sessions', async () => {
  const { service, workspace } = await fixture()
  const page = await service.listThreads(workspace)
  expect(page.data.map(({ id }) => id)).toEqual(['external'])
  expect(page.nextCursor).toBeNull()
})

test('ACP follows hidden-only pages and keeps a cursor for visible older sessions', async () => {
  const { service, workspace } = await fixture()
  await writeFile(join(workspace, 'paged'), '')
  const first = await service.listThreads(workspace)
  expect(first.data.map(({ id }) => id)).toEqual(['external'])
  expect(first.nextCursor).toBe('older')
  const last = await service.listThreads(workspace, first.nextCursor!)
  expect(last.data.map(({ id }) => id)).toEqual(['older'])
  expect(last.nextCursor).toBeNull()
})
