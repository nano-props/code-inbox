import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ActivityItem } from '#/shared/threads.ts'
import { openAttachmentStore } from '#/server/threads/message-attachments.ts'
import { CodexRequestError } from '#/server/threads/codex-client.ts'
import type { Codex } from '#/server/threads/codex-client.ts'
import { createCodexBackend } from '#/server/threads/codex-backend.ts'
import { createThreadService } from '#/server/threads/thread-service.ts'
import type { PendingThreadEvent } from '#/server/threads/thread-service.ts'

const thread = { id: 'thread', cwd: '/workspace', preview: '', updatedAt: 0 }
const turn = { id: 'turn', status: 'inProgress', items: [] }
let temporary: string | undefined

async function setup({ readThreadId, turnResponse = { turn } }: { readThreadId?: string; turnResponse?: object } = {}) {
  temporary = await mkdtemp(join(tmpdir(), 'inbox-thread-'))
  const storage = await openAttachmentStore(join(temporary, 'uploads'), 8192)
  const listeners: Codex['listeners'] = new Set()
  const requests: { method: string; params: object }[] = []
  const replies: Parameters<Codex['reply']>[0][] = []
  let readError: Error | undefined
  let turnError: Error | undefined
  let turnStarted: (() => void) | undefined
  let interrupt: (() => void) | undefined
  let readHistory: ((cursor: unknown) => { data: object[]; nextCursor: string | null }) | undefined
  const disconnectListeners = new Set<() => void>()
  let lateRejection: ((error: CodexRequestError) => void) | undefined
  let sandbox = { type: 'workspaceWrite' }
  const backend = createCodexBackend({
    listeners,
    disconnectListeners,
    reply(packet) { replies.push(packet) },
    async request<T>(method: string, params: object, onLateRejection?: (error: CodexRequestError) => void) {
      requests.push({ method, params })
      if (method === 'config/read') {
        return {
          config: {
            model: 'configured', model_provider: 'custom', model_reasoning_effort: 'high',
            sandbox_workspace_write: {
              writable_roots: ['/additional-root'],
              network_access: true,
              exclude_tmpdir_env_var: true,
              exclude_slash_tmp: true,
            },
          },
        } as T
      }
      if (method === 'model/list') {
        return ('cursor' in params && params.cursor
          ? { data: [{ model: 'second', displayName: 'Second' }], nextCursor: null }
          : { data: [
              {
                model: 'first', displayName: 'First', isDefault: true, defaultReasoningEffort: 'medium',
                supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }],
              },
              { model: 'hidden', displayName: 'Hidden', hidden: true },
            ], nextCursor: 'more' }) as T
      }
      if (method === 'thread/start') {
        sandbox = { type: 'sandbox' in params && params.sandbox === 'danger-full-access' ? 'dangerFullAccess' : 'workspaceWrite' }
        return { thread, model: 'model' in params ? params.model : undefined, sandbox } as T
      }
      if (method === 'thread/read' || method === 'thread/resume') {
        if (method === 'thread/read' && readError) throw readError
        const id = readThreadId ?? ('threadId' in params ? params.threadId : thread.id)
        return { thread: { ...thread, id, model: 'first', modelProvider: 'custom', reasoningEffort: 'medium' }, sandbox } as T
      }
      if (method === 'thread/turns/list') {
        return (readHistory?.('cursor' in params ? params.cursor : undefined)
          ?? { data: [{ ...turn, status: 'completed' }], nextCursor: null }) as T
      }
      if (method === 'thread/list') {
        return { data: [], nextCursor: null } as T
      }
      if (['thread/name/set', 'thread/archive', 'thread/unarchive', 'thread/delete'].includes(method)) {
        return {} as T
      }
      if (method === 'turn/interrupt') {
        interrupt?.()
        return {} as T
      }
      if (method === 'turn/start') {
        lateRejection = onLateRejection
        turnStarted?.()
        if (turnError) throw turnError
        if ('sandboxPolicy' in params && params.sandboxPolicy) sandbox = params.sandboxPolicy as typeof sandbox
        return turnResponse as T
      }
      throw new Error('Unexpected request ' + method)
    },
  }, storage.directory)
  const threadService = createThreadService(backend, storage)

  function emit(packet: Parameters<Codex['reply']>[0]) {
    for (const listener of listeners) listener(packet)
  }

  return {
    threadService, requests, replies, emit,
    requestMethods: () => requests.map(({ method }) => method),
    failRead: (error: Error) => { readError = error },
    setHistory: (read: typeof readHistory) => { readHistory = read },
    disconnect() { for (const listener of disconnectListeners) listener() },
    failTurn: (error: Error | undefined) => { turnError = error },
    rejectLate: (error: CodexRequestError) => lateRejection?.(error),
    onTurnStart: (notify: () => void) => { turnStarted = notify },
    onInterrupt: (notify: () => void) => { interrupt = notify },
    expectUnmanaged(threadId: string) {
      const id = 'unmanaged'
      const replyCount = replies.length
      emit({ id, method: 'item/commandExecution/requestApproval', params: { threadId, itemId: 'command' } })
      expect(replies.slice(replyCount)).toMatchObject([{ id, error: { code: -32601 } }])
    },
  }
}

afterEach(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true })
})

test('history distinguishes unavailable threads from an App Server failure', async () => {
  const { threadService, failRead } = await setup()
  for (const message of ['thread not loaded: thread', 'invalid thread id: invalid length']) {
    failRead(new CodexRequestError(message))
    await expect(threadService.getThreadHistory(thread.cwd, thread.id)).rejects.toMatchObject({ code: 'threadNotFound', status: 404 })
  }
  const failure = new Error('Codex did not respond to thread/read')
  failRead(failure)
  await expect(threadService.getThreadHistory(thread.cwd, thread.id)).rejects.toBe(failure)
})

test('history and archive lookups use the requested ID when thread/read returns a canonical ID', async () => {
  const { threadService, requests } = await setup({ readThreadId: thread.id })
  const result = await threadService.getThreadHistory(thread.cwd, 'THREAD', 'older')
  expect(result.thread.id).toBe(thread.id)
  expect(requests).toEqual([
    { method: 'thread/read', params: { threadId: 'THREAD' } },
    { method: 'thread/turns/list', params: { threadId: 'THREAD', cursor: 'older', itemsView: 'full', sortDirection: 'desc', limit: 25 } },
    { method: 'thread/list', params: { cwd: thread.cwd, includedThreadIds: ['THREAD'], modelProviders: [], archived: true, limit: 1 } },
  ])
})

test('thread mutations notify only their workspace, including stored threads without a runtime', async () => {
  const { threadService, emit } = await setup()
  const updates: PendingThreadEvent[] = []
  const unrelated: PendingThreadEvent[] = []
  const unsubscribe = threadService.subscribe(thread.cwd, (event) => updates.push(event))
  threadService.subscribe('/other-workspace', (event) => unrelated.push(event))

  const rename = await threadService.renameThread(thread.cwd, thread.id, 'Updated title')
  const archive = await threadService.changeThread(thread.cwd, thread.id, 'archive')
  emit({ method: 'thread/archived', params: { threadId: thread.id } })
  const restore = await threadService.changeThread(thread.cwd, thread.id, 'unarchive')
  const remove = await threadService.changeThread(thread.cwd, thread.id, 'delete')
  unsubscribe()
  await threadService.renameThread(thread.cwd, thread.id, 'After disconnect')

  expect(updates).toEqual([rename, archive, restore, remove])
  expect(updates.map((event) => 'revision' in event && event.revision)).toEqual([1, 2, 3, 4])
  expect(unrelated).toEqual([])
})

test('a rename publishes once when Codex also reports the name change', async () => {
  const { threadService, emit } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'hello')
  const updates: PendingThreadEvent[] = []
  threadService.subscribe(thread.cwd, (event) => updates.push(event))
  const renamed = await threadService.renameThread(thread.cwd, thread.id, 'Updated title')
  emit({ method: 'thread/name/updated', params: { threadId: thread.id, threadName: 'Updated title' } })
  expect(renamed).toEqual({ type: 'threadRenamed', threadId: thread.id, name: 'Updated title', revision: 1 })
  expect(updates).toEqual([renamed])
})

test('approvals resolve once and only turn boundaries invalidate the thread list', async () => {
  const { threadService, emit, replies } = await setup()
  const updates: PendingThreadEvent[] = []
  threadService.subscribe(thread.cwd, (event) => updates.push(event))
  await threadService.sendMessage(thread.cwd, thread.id, 'hello')
  const params = { threadId: thread.id, itemId: 'command' }
  emit({ id: 'unmanaged', method: 'item/commandExecution/requestApproval', params: { ...params, threadId: 'external' } })
  emit({ id: 1, method: 'item/commandExecution/requestApproval', params })
  threadService.decideApproval(thread.cwd, thread.id, '1', 'accept')
  const resolved = threadService.live(thread.id)
  const eventCount = updates.length
  emit({ method: 'serverRequest/resolved', params: { threadId: thread.id, requestId: 1 } })
  expect(threadService.live(thread.id)).toBe(resolved)
  expect(replies).toEqual([
    { id: 'unmanaged', error: { code: -32601, message: 'This request is unavailable in code-inbox' } },
    { id: 1, result: { decision: 'accept' } },
  ])
  expect(updates).toHaveLength(eventCount)
  expect(updates.filter(({ type }) => type === 'threadListInvalidated')).toHaveLength(1)

  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
  expect(updates.filter(({ type }) => type === 'threadListInvalidated')).toHaveLength(2)
})

test('model catalogs follow workspace configuration and include all picker-visible pages', async () => {
  const { threadService, requests } = await setup()
  expect(await threadService.models(thread.cwd)).toEqual({
    defaultModel: 'configured', defaultReasoningEffort: 'high', models: [
      { model: 'first', displayName: 'First', reasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'medium' },
      { model: 'second', displayName: 'Second', reasoningEfforts: [] },
    ],
  })
  expect(requests).toEqual([
    { method: 'config/read', params: { cwd: thread.cwd } },
    { method: 'model/list', params: { modelProvider: 'custom', includeHidden: false, cursor: null } },
    { method: 'model/list', params: { modelProvider: 'custom', includeHidden: false, cursor: 'more' } },
  ])
})

test('only the latest 128 completed runtimes are kept and active approvals survive eviction', async () => {
  const { threadService, emit, expectUnmanaged } = await setup()
  const activeId = 'active'
  await threadService.sendMessage(thread.cwd, activeId, 'still running')
  emit({ id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: activeId, itemId: 'command' } })

  for (let index = 0; index <= 128; index++) {
    const id = 'completed-' + index
    await threadService.sendMessage(thread.cwd, id, 'finish')
    emit({ method: 'turn/completed', params: { threadId: id, turn: { ...turn, status: 'completed' } } })
  }

  expect(threadService.live('completed-0')).toEqual({ approvals: [], revision: 0 })
  expectUnmanaged('completed-0')
  expect(threadService.live('completed-1').turn?.status).toBe('completed')
  expect(threadService.live('completed-128').turn?.status).toBe('completed')
  expect(threadService.live(activeId).turn?.status).toBe('inProgress')
  expect(threadService.live(activeId).approvals).toHaveLength(1)
  expect((await threadService.getThreadHistory(thread.cwd, 'completed-0')).turns[0]?.status).toBe('completed')
  expect((await threadService.sendMessage(thread.cwd, 'completed-0', 'resume')).live.turn?.status).toBe('inProgress')
})

test('models and reasoning effort apply to new and resumed threads', async () => {
  const { threadService, requests, emit } = await setup()
  const created = await threadService.sendMessage(thread.cwd, undefined, 'first message', [], { model: 'first', effort: 'low' })
  expect(created.thread).toMatchObject({ model: 'first', reasoningEffort: 'low' })
  expect(requests[0]).toMatchObject({ method: 'thread/start', params: { model: 'first' } })
  expect(requests[1]).toMatchObject({ method: 'turn/start', params: { effort: 'low' } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  const files = [new File(['sample'], 'sample.txt')]
  const updated = await threadService.sendMessage(thread.cwd, thread.id, 'follow-up', files, { model: 'second', effort: 'high' })
  expect(updated.thread).toMatchObject({ id: thread.id, model: 'second', reasoningEffort: 'high' })
  expect(requests.at(-1)).toMatchObject({ method: 'turn/start', params: { threadId: thread.id, model: 'second', effort: 'high' } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  const inherited = await threadService.sendMessage(thread.cwd, thread.id, 'same configuration')
  expect(inherited.thread.reasoningEffort).toBe('medium')
  expect(requests.at(-1)).toMatchObject({ method: 'turn/start', params: { effort: 'medium' } })
})

test('an immediate Codex interrupt retries only while the same turn is running', async () => {
  const { threadService, requests, onInterrupt, emit } = await setup()
  await threadService.sendMessage(thread.cwd, undefined, 'start a turn')
  let attempts = 0
  onInterrupt(() => {
    if (++attempts === 1) throw new CodexRequestError('no active turn to interrupt')
  })
  await threadService.interruptThread(thread.cwd, thread.id)
  expect(requests.filter(({ method }) => method === 'turn/interrupt')).toEqual([
    { method: 'turn/interrupt', params: { threadId: thread.id, turnId: turn.id } },
    { method: 'turn/interrupt', params: { threadId: thread.id, turnId: turn.id } },
  ])

  onInterrupt(() => {
    attempts++
    emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
    throw new CodexRequestError('no active turn to interrupt')
  })
  await threadService.interruptThread(thread.cwd, thread.id)
  expect(attempts).toBe(3)
  expect(threadService.live(thread.id).turn?.status).toBe('completed')
})

test('each approval mode sets permissions and can restore the workspace sandbox', async () => {
  const { threadService, requests, emit } = await setup()
  await threadService.sendMessage(thread.cwd, undefined, 'no prompts', [], { approvalPolicy: 'never' })
  expect(requests[0]).toMatchObject({ method: 'thread/start', params: { sandbox: 'workspace-write', approvalPolicy: 'never' } })
  expect(requests[1]).toMatchObject({ method: 'turn/start', params: { approvalPolicy: 'never' } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  await threadService.sendMessage(thread.cwd, thread.id, 'full access', [], { sandbox: 'danger-full-access' })
  expect(requests.at(-2)).toMatchObject({ method: 'thread/resume', params: { sandbox: 'danger-full-access', approvalPolicy: 'never' } })
  expect(requests.at(-1)).toMatchObject({
    method: 'turn/start', params: { sandboxPolicy: { type: 'dangerFullAccess' }, approvalPolicy: 'never' },
  })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  await threadService.sendMessage(thread.cwd, thread.id, 'ask again', [new File(['sample'], 'sample.txt')])
  expect(requests.at(-3)).toMatchObject({ method: 'thread/resume', params: { sandbox: 'workspace-write', approvalPolicy: 'on-request' } })
  expect(requests.at(-2)).toEqual({ method: 'config/read', params: { cwd: thread.cwd } })
  expect(requests.at(-1)).toMatchObject({
    method: 'turn/start',
    params: {
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: ['/additional-root'],
        networkAccess: true,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
      approvalPolicy: 'on-request',
    },
  })
})

test('approvals retain command cwd and file scope even when the patch notification arrives later', async () => {
  const { threadService, emit } = await setup()
  await threadService.sendMessage(thread.cwd, undefined, 'sample')
  emit({
    id: 1, method: 'item/commandExecution/requestApproval',
    params: { threadId: thread.id, itemId: 'command', command: 'ls', cwd: '/workspace/subdirectory' },
  })
  emit({
    id: 2, method: 'item/fileChange/requestApproval',
    params: { threadId: thread.id, itemId: 'patch', grantRoot: '/workspace/docs' },
  })
  emit({
    method: 'item/started',
    params: {
      threadId: thread.id, turnId: turn.id,
      item: { id: 'patch', type: 'fileChange', changes: [
        { path: '/workspace/docs/old.txt', kind: { type: 'update', move_path: '/workspace/docs/new.txt' } },
      ] },
    },
  })
  expect(threadService.live(thread.id).approvals).toMatchObject([
    { id: '1', kind: 'runCommand', command: 'ls', cwd: '/workspace/subdirectory' },
    { id: '2', kind: 'changeFiles', grantRoot: '/workspace/docs', changes: [
      { path: '/workspace/docs/old.txt', kind: 'update', movePath: '/workspace/docs/new.txt' },
    ] },
  ])
})

test('a rejection releases attachments, and a full quota rejects before starting another thread', async () => {
  const { threadService, requestMethods, requests, failTurn, expectUnmanaged } = await setup()
  const files = [new File(['sample'], 'sample.txt')]
  failTurn(new CodexRequestError('Rejected'))
  await expect(threadService.sendMessage(thread.cwd, undefined, '', files)).rejects.toThrow('Rejected')
  expectUnmanaged(thread.id)
  failTurn(undefined)
  await threadService.sendMessage(thread.cwd, undefined, '', files)
  await expect(threadService.sendMessage(thread.cwd, undefined, '', files)).rejects.toMatchObject({ code: 'attachmentStorageFull' })
  expect(requestMethods()).toEqual(['thread/start', 'turn/start', 'thread/start', 'turn/start'])
  expect(requests.at(-1)?.params).toMatchObject({
    input: [{
      type: 'text', text: expect.stringContaining('"name":"sample.txt"'),
      text_elements: [{ byteRange: { start: 0, end: expect.any(Number) }, placeholder: 'code-inbox:attachments:v1' }],
    }],
  })
})

test('image attachments include a local image input after the marked text', async () => {
  const { threadService, requests } = await setup()
  const bytes = Uint8Array.fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=')
  await threadService.sendMessage(thread.cwd, undefined, 'See image', [new File([bytes], 'sample.png')])
  expect(requests.at(-1)).toMatchObject({
    method: 'turn/start',
    params: { input: [
      { type: 'text', text: expect.stringContaining('"name":"sample.png"') },
      { type: 'localImage', path: expect.stringMatching(/\/batch-[a-z\d]+\/1\.png$/i) },
    ] },
  })
})

test('a message receipt recovers a turn announced before a lost response and deduplicates concurrent sends', async () => {
  const { threadService, requestMethods, failTurn, onTurnStart, emit } = await setup()
  failTurn(new Error('No RPC response'))
  onTurnStart(() => emit({
    method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } },
  }))
  const args = [thread.cwd, undefined, 'sample', [], {}, 'first-receipt'] as const
  const [first, duplicate] = await Promise.all([threadService.sendMessage(...args), threadService.sendMessage(...args)])
  expect(first.turnId).toBe(turn.id)
  expect(first.live.turn?.status).toBe('completed')
  expect(first.live.turnReceiptId).toBe('first-receipt')
  expect(duplicate).toEqual(first)
  expect(await threadService.messageReceipt(thread.cwd, 'first-receipt')).toEqual(first)
  expect(requestMethods()).toEqual(['thread/start', 'turn/start'])
  emit({ method: 'turn/started', params: { threadId: thread.id, turn: { ...turn, id: 'another-turn' } } })
  const receipt = await threadService.messageReceipt(thread.cwd, 'first-receipt')
  expect(receipt.turnId).toBe(turn.id)
  expect(receipt.live.turn?.id).toBe('another-turn')
  expect(receipt.live.turnReceiptId).toBeUndefined()
})

test('an unreadable turn snapshot keeps its parsing error in the message receipt', async () => {
  const { threadService } = await setup({ turnResponse: { turn: { id: turn.id } } })
  await expect(threadService.sendMessage(thread.cwd, undefined, 'sample', [], {}, 'malformed')).rejects.toBeInstanceOf(TypeError)
  await expect(threadService.messageReceipt(thread.cwd, 'malformed')).rejects.toBeInstanceOf(TypeError)
})

test('a live turn already received through notifications supplies the initial snapshot', async () => {
  const { threadService, emit, onTurnStart } = await setup({ turnResponse: { turn: { id: turn.id } } })
  onTurnStart(() => emit({ method: 'turn/started', params: { threadId: thread.id, turn } }))
  const result = await threadService.sendMessage(thread.cwd, thread.id, 'sample', [], {}, 'live')
  expect(result.turnId).toBe(turn.id)
  expect(result.live.turn).toMatchObject({ id: turn.id, status: 'inProgress', messages: [] })
})

test('checking an unconfirmed or missing receipt never starts another turn', async () => {
  const { threadService, requestMethods, failTurn, emit } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, undefined, 'sample', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  for (const id of ['uncertain', 'missing']) {
    await expect(threadService.messageReceipt(thread.cwd, id)).rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  }
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'another message', [], {}, 'second')).rejects.toMatchObject({
    code: 'previousMessageUnconfirmed',
  })
  expect(requestMethods()).toEqual(['thread/start', 'turn/start', 'thread/read'])
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  expect(await threadService.messageReceipt(thread.cwd, 'uncertain')).toMatchObject({ turnId: turn.id, live: { turn: { id: turn.id } } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
  failTurn(undefined)
  await threadService.sendMessage(thread.cwd, thread.id, 'another message', [], {}, 'third')
  expect(requestMethods().slice(-3)).toEqual(['thread/read', 'thread/resume', 'turn/start'])
})

test('Codex reconciles an interrupted submission against the native client message ID after restart', async () => {
  const { threadService, requests, failTurn, setHistory, disconnect } = await setup()
  failTurn(new Error('Codex App Server exited'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'same input', [], {}, 'receipt')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  expect(requests.at(-1)?.params).toMatchObject({ clientUserMessageId: 'receipt' })

  disconnect()
  setHistory((cursor) => cursor ? {
    data: [{ ...turn, id: 'persisted-turn', items: [{ type: 'userMessage', clientId: 'receipt' }] }], nextCursor: null,
  } : {
    data: [{ ...turn, id: 'other-turn', items: [{ type: 'userMessage', clientId: 'other' }] }], nextCursor: 'older',
  })
  expect(await threadService.messageReceipt(thread.cwd, 'receipt')).toMatchObject({ turnId: 'persisted-turn' })
  expect(requests.slice(-2).map(({ method }) => method)).toEqual(['thread/turns/list', 'thread/turns/list'])
})

test('Codex releases an unrecorded submission and its attachment quota after restart', async () => {
  const { threadService, failTurn, setHistory, disconnect } = await setup()
  const files = [new File(['contents'], 'receipt.txt')]
  failTurn(new Error('Codex App Server exited'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'crashed', files, {}, 'undelivered')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  disconnect()
  setHistory(() => ({ data: [{ ...turn, items: [{ type: 'userMessage', clientId: null }] }], nextCursor: null }))
  failTurn(undefined)
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'next', files, {}, 'next')).resolves.toMatchObject({ turnId: turn.id })
  await expect(threadService.messageReceipt(thread.cwd, 'undelivered')).rejects.toMatchObject({ code: 'messageNotAccepted' })
})

test('a late Codex rejection resolves the receipt and releases the thread', async () => {
  const { threadService, failTurn, rejectLate, expectUnmanaged } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, undefined, 'sample', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  rejectLate(new CodexRequestError('Rejected after the deadline'))
  await expect(threadService.messageReceipt(thread.cwd, 'uncertain')).rejects.toThrow('Rejected after the deadline')
  expectUnmanaged(thread.id)
  failTurn(undefined)
  expect((await threadService.sendMessage(thread.cwd, thread.id, 'another message', [], {}, 'new')).live.turn?.id).toBe(turn.id)
})

test('progress streams official summary parts and tool status into the finished turn', async () => {
  const { threadService, emit } = await setup()
  await threadService.sendMessage(thread.cwd, undefined, 'sample')
  const turnParams = { threadId: thread.id, turnId: turn.id }
  const beforeStalePlan = threadService.live(thread.id)
  emit({ method: 'turn/plan/updated', params: { threadId: thread.id, turnId: 'previous-turn' } })
  expect(threadService.live(thread.id)).toBe(beforeStalePlan)
  emit({ method: 'turn/plan/updated', params: {
    ...turnParams, plan: [{ step: 'Read the project', status: 'inProgress' }],
  } })
  for (const [summaryIndex, delta] of [[0, 'Check '], [0, 'the project'], [1, 'Then run checks']]) {
    emit({ method: 'item/reasoning/summaryTextDelta', params: {
      ...turnParams, itemId: 'reasoning', summaryIndex, delta,
    } })
  }
  emit({ method: 'item/reasoning/textDelta', params: {
    ...turnParams, itemId: 'reasoning', contentIndex: 0, delta: 'raw reasoning sentinel',
  } })
  const command = {
    id: 'command', type: 'commandExecution', command: 'cat README.md && cat guide.md && cat README.md', cwd: '/workspace',
    aggregatedOutput: 'This output is not part of the activity details',
    commandActions: [
      { type: 'read', path: 'README.md' },
      { type: 'read', path: 'guide.md' },
      { type: 'read', path: 'README.md' },
    ],
  }
  const files = {
    id: 'patch', type: 'fileChange', changes: [
      { path: 'old.md', kind: { type: 'update', move_path: 'new.md' }, diff: 'internal patch contents' },
      { path: 'guide.md', kind: { type: 'add' } },
      { path: 'obsolete.md', kind: { type: 'delete' } },
    ],
  }
  emit({ method: 'item/started', params: { ...turnParams, item: { ...command, status: 'inProgress' } } })
  emit({ method: 'item/started', params: { ...turnParams, item: { ...files, status: 'inProgress' } } })
  const activity = threadService.live(thread.id).turn?.activity
  const runningCommand = {
    id: 'command', kind: 'read', status: 'inProgress',
    details: {
      type: 'command', command: command.command, cwd: '/workspace',
      reads: { paths: ['README.md', 'guide.md'], total: 2 },
    },
  } satisfies ActivityItem
  const runningFiles = {
    id: 'patch', kind: 'files', status: 'inProgress',
    details: { type: 'files', total: 3, changes: [
      { path: 'old.md', kind: 'update', movePath: 'new.md' },
      { path: 'guide.md', kind: 'add' },
      { path: 'obsolete.md', kind: 'delete' },
    ] },
  } satisfies ActivityItem
  expect(activity?.items[1]).toEqual(runningCommand)
  expect(activity?.items[2]).toEqual(runningFiles)
  const completed = [
    { id: 'command', type: 'commandExecution', status: 'completed' },
    { id: 'patch', type: 'fileChange', status: 'completed' },
  ]
  for (const item of completed) emit({ method: 'item/completed', params: { ...turnParams, item } })
  emit({ method: 'turn/completed', params: {
    threadId: thread.id, turn: { ...turn, status: 'completed', items: completed },
  } })
  expect(threadService.live(thread.id).turn?.activity).toEqual({
    items: [
      { id: 'reasoning', kind: 'summary', sections: ['Check the project', 'Then run checks'] },
      { ...runningCommand, status: 'completed' },
      { ...runningFiles, status: 'completed' },
    ],
    plan: { steps: [{ step: 'Read the project', status: 'inProgress' }] },
  })
})
