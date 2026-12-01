import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAcpBackend } from '#/server/threads/acp/acp-backend.ts'
import { createThreadService } from '#/server/threads/thread-service.ts'
import { openAttachmentStore } from '#/server/threads/message-attachments.ts'
import { replayAcpHistory } from './acp-turn.ts'

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => { await cleanup?.() })

async function fixture() {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'inbox-acp-test-')))
  const executable = join(workspace, 'agent.ts')
  const deletionFile = join(workspace, 'deleted')
  await writeFile(executable, `#!${process.execPath}
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'

const sessions = new Set(['external'])
const pending = new Map()
const prompts = new Map()
const permissionReplies = new Map()
let nextSessionId = 0
function send(fields) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...fields }) + '\\n')
}
function replay(sessionId, role, text) {
  send({ method: 'session/update', params: { sessionId, update: {
    sessionUpdate: role + '_message_chunk', content: { type: 'text', text },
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
      }
      if (prompts.has(sessionId)) {
        const text = prompts.get(sessionId)
        replay(sessionId, 'user', text)
        if (text === 'normalized') replay(sessionId, 'agent', 'Canonical reply')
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
        replay(sessionId, 'agent', 'Streamed reply')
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
  })
  const service = createThreadService(backend, storage)
  cleanup = async () => {
    await backend.stop()
    await rm(workspace, { recursive: true, force: true })
  }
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
  const dispatch = Promise.withResolvers<string>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type === 'live' && service.live(event.threadId).pendingTurn?.receiptId === 'waiting') {
      dispatch.resolve(event.threadId)
    }
  })
  let settled = false
  const sending = service.sendMessage(workspace, undefined, 'hold', [], {}, 'waiting').finally(() => { settled = true })
  const thread = await dispatch.promise
  expect(settled).toBe(false)
  expect(service.live(thread).turn).toBeUndefined()
  const reconnected = Promise.withResolvers<string>()
  const stopReplay = service.subscribe(workspace, (event) => {
    if (event.type === 'live') reconnected.resolve(event.threadId)
  })
  expect(await reconnected.promise).toBe(thread)
  stopReplay()
  await service.interruptThread(workspace, thread)
  expect((await sending).live.turn?.status).toBe('interrupted')
  unsubscribe()
})

test('ACP keeps an unknown receipt without locking the session after a prompt error', async () => {
  const { service, workspace } = await fixture()
  await expect(service.sendMessage(workspace, 'external', 'internal-error', [], {}, 'first'))
    .rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  const sent = await service.sendMessage(workspace, 'external', 'end_turn', [], {}, 'second')
  expect(sent.live.turnReceiptId).toBe('second')
  await expect(service.messageReceipt(workspace, 'first')).rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
})

test('ACP gives each live turn its own identity even when the agent omits a cancelled turn from replay', async () => {
  const { service, workspace } = await fixture()
  const dispatch = Promise.withResolvers<void>()
  const unsubscribe = service.subscribe(workspace, (event) => {
    if (event.type === 'live' && service.live(event.threadId).pendingTurn?.receiptId === 'cancelled') dispatch.resolve()
  })
  const sending = service.sendMessage(workspace, 'external', 'hold', [], {}, 'cancelled')
  await dispatch.promise
  await service.interruptThread(workspace, 'external')
  const cancelled = await sending
  unsubscribe()
  await writeFile(join(workspace, 'edited'), '')
  expect((await service.getThreadHistory(workspace, 'external')).turns).toHaveLength(1)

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
  expect(history.live.turn).toBeUndefined()
  expect((await service.messageReceipt(workspace, 'original')).turnId).toBe(turnId)
})

test('ACP may omit a cancelled turn from the refreshed history', async () => {
  const { service, workspace } = await fixture()
  await service.getThreadHistory(workspace, 'external')
  const cancelled = await service.sendMessage(workspace, 'external', 'repeat')
  expect(cancelled.live.turn?.status).toBe('interrupted')
  const history = await service.getThreadHistory(workspace, 'external')
  expect(history.turns.map(({ messages }) => messages[0]?.text)).toEqual(['Original message'])
  expect(history.live.turn).toBeUndefined()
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
    expect((await service.getThreadHistory(workspace, result.thread.id)).turns).toMatchObject([{ status: 'recorded' }])
  }
})

test('ACP keeps a known session open when the native list omits it', async () => {
  const { service, workspace, deletionFile } = await fixture()
  const { turnId } = await service.sendMessage(workspace, 'external', 'end_turn')
  await writeFile(deletionFile, '')
  expect((await service.listThreads(workspace)).data).toEqual([])
  const history = await service.getThreadHistory(workspace, 'external')
  expect(history.turns[0]).toMatchObject({ status: 'recorded', messages: [{ text: 'end_turn' }] })
  expect(history.live.turn).toBeUndefined()
  expect(service.live('external').turn?.id).toBe(turnId)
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

test('ACP reuses cached history for older pages and checks the agent for the latest page', async () => {
  const { service, workspace } = await fixture()
  const initial = await service.getThreadHistory(workspace, 'external')
  await writeFile(join(workspace, 'replacement'), '')
  await writeFile(join(workspace, 'load-error'), '')

  const older = await service.getThreadHistory(workspace, 'external', '1')
  expect(older.turns).toEqual(initial.turns)
  await expect(service.getThreadHistory(workspace, 'external')).rejects.toThrow('History is temporarily unavailable')

  await rm(join(workspace, 'load-error'))
  const latest = await service.getThreadHistory(workspace, 'external')
  expect(latest.turns[0]?.messages[0]?.text).toBe('Reloaded message')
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
