import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ActivityItem } from '#/shared/threads.ts'
import { openAttachmentStore } from '#/server/threads/message-attachments.ts'
import { CodexRequestError } from '#/server/threads/codex-client.ts'
import type { Codex, CodexResponse } from '#/server/threads/codex-client.ts'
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
  type HistoryPage = { data: object[]; nextCursor: string | null }
  let readHistory: ((cursor: unknown) => HistoryPage | Promise<HistoryPage>) | undefined
  const disconnectListeners = new Set<() => void>()
  let lateResponse: ((response: CodexResponse<unknown>) => void) | undefined
  let sandbox = { type: 'workspaceWrite' }
  const backend = createCodexBackend({
    listeners,
    disconnectListeners,
    reply(packet) { replies.push(packet) },
    async request<T>(method: string, params: object, onLateResponse?: (response: CodexResponse<T>) => void) {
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
        return await (readHistory?.('cursor' in params ? params.cursor : undefined)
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
        lateResponse = (response) => onLateResponse?.(response as CodexResponse<T>)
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
    respondLate: (response: CodexResponse<unknown>) => lateResponse?.(response),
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
    { method: 'thread/turns/list', params: { threadId: 'THREAD', cursor: 'older', itemsView: 'full', sortDirection: 'desc', limit: 10 } },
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
  await threadService.interruptThread(thread.cwd, thread.id, 'previous-turn')
  expect(attempts).toBe(0)
  await threadService.interruptThread(thread.cwd, thread.id, turn.id)
  expect(requests.filter(({ method }) => method === 'turn/interrupt')).toEqual([
    { method: 'turn/interrupt', params: { threadId: thread.id, turnId: turn.id } },
    { method: 'turn/interrupt', params: { threadId: thread.id, turnId: turn.id } },
  ])

  onInterrupt(() => {
    attempts++
    emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
    throw new CodexRequestError('no active turn to interrupt')
  })
  await threadService.interruptThread(thread.cwd, thread.id, turn.id)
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
    method: 'turn/completed', params: {
      threadId: thread.id, turn: {
        ...turn, status: 'completed', items: [{ type: 'userMessage', clientId: 'first-receipt' }],
      },
    },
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
  expect(receipt).toMatchObject({ turnId: turn.id, live: { turn: { id: 'another-turn' } } })
  expect('live' in receipt && receipt.live.turnReceiptId).toBeUndefined()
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
  const { threadService, requestMethods, failTurn, emit, respondLate, setHistory } = await setup()
  failTurn(new Error('No RPC response'))
  setHistory((cursor) => cursor === 'older'
    ? { data: [{ ...turn, items: [{ type: 'userMessage', clientId: 'uncertain' }] }], nextCursor: null }
    : { data: [], nextCursor: 'older' })
  await expect(threadService.sendMessage(thread.cwd, undefined, 'sample', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  await expect(threadService.messageReceipt(thread.cwd, 'uncertain')).rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  await expect(threadService.messageReceipt(thread.cwd, 'missing')).rejects.toMatchObject({ code: 'messageReceiptMissing' })
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'another message', [], {}, 'second')).rejects.toMatchObject({
    code: 'previousMessageUnconfirmed',
  })
  expect(requestMethods()).toEqual(['thread/start', 'turn/start', 'thread/turns/list', 'thread/read', 'thread/turns/list'])
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  await expect(threadService.messageReceipt(thread.cwd, 'uncertain')).rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  expect(threadService.live(thread.id).turnReceiptId).toBeUndefined()
  respondLate({ result: { turn } })
  expect(await threadService.messageReceipt(thread.cwd, 'uncertain')).toMatchObject({
    turnId: turn.id, live: { turnReceiptId: 'uncertain', turn: { id: turn.id } },
  })
  const replay: PendingThreadEvent[] = []
  const unsubscribe = threadService.subscribe(thread.cwd, (event) => replay.push(event))
  expect(replay).toEqual([{ type: 'live', threadId: thread.id, revision: threadService.live(thread.id).revision }])
  unsubscribe()
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
  failTurn(undefined)
  await threadService.sendMessage(thread.cwd, thread.id, 'another message', [], {}, 'third')
  expect(requestMethods().slice(-3)).toEqual(['thread/read', 'thread/resume', 'turn/start'])
})

test('an older completion can neither confirm nor replace a newer uncertain send', async () => {
  const { threadService, emit, failTurn, onTurnStart } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'first', [], {}, 'first-receipt')
  const first = { ...turn, status: 'completed', items: [{ type: 'userMessage', clientId: 'first-receipt' }] }
  const recent = { ...turn, id: 'recent' }
  const stale = { method: 'turn/completed', params: { threadId: thread.id, turn: first } }
  emit(stale)
  emit({ method: 'turn/started', params: { threadId: thread.id, turn: recent } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...recent, status: 'completed' } } })
  const before = threadService.live(thread.id)

  failTurn(new Error('No RPC response'))
  onTurnStart(() => emit(stale))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'third', [], {}, 'third-receipt'))
    .rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  emit(stale)
  expect(threadService.live(thread.id)).toBe(before)
  await expect(threadService.messageReceipt(thread.cwd, 'third-receipt')).rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  await expect(threadService.messageReceipt(thread.cwd, 'first-receipt')).resolves.toMatchObject({ turnId: first.id })

  emit({ method: 'turn/completed', params: {
    threadId: thread.id,
    turn: { id: 'third', status: 'completed', items: [{ type: 'userMessage', clientId: 'third-receipt' }] },
  } })
  await expect(threadService.messageReceipt(thread.cwd, 'third-receipt')).resolves.toMatchObject({
    turnId: 'third', live: { turnReceiptId: 'third-receipt', turn: { id: 'third' } },
  })
})

test.each([false, true])('a late exact receipt confirms a finished turn without reopening it (history read: %s)', async (readHistory) => {
  const { threadService, failTurn, emit, setHistory } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, undefined, 'original', [], {}, 'original'))
    .rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  const completed = { ...turn, status: 'completed' }
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: completed } })
  if (readHistory) {
    setHistory(() => ({ data: [completed], nextCursor: null }))
    await threadService.getThreadHistory(thread.cwd, thread.id)
  }
  setHistory(() => { throw new Error('History is temporarily unavailable') })

  emit({ method: 'turn/started', params: {
    threadId: thread.id, turn: { ...turn, items: [{ type: 'userMessage', clientId: 'original' }] },
  } })
  const live = threadService.live(thread.id)
  await expect(threadService.messageReceipt(thread.cwd, 'original')).resolves.toMatchObject({
    turnId: turn.id, live: { turnReceiptId: 'original' },
  })
  if (readHistory) {
    expect(live.storedTurnId).toBe(turn.id)
    expect(live.turn).toBeUndefined()
  } else {
    expect(live.turn).toMatchObject({ id: turn.id, status: 'completed' })
  }
})

test('an acknowledgment from an exited agent cannot recreate a running turn', async () => {
  const { threadService, onTurnStart, disconnect } = await setup()
  onTurnStart(disconnect)

  await expect(threadService.sendMessage(thread.cwd, undefined, 'first', [], {}, 'first')).resolves.toMatchObject({ turnId: turn.id })
  expect(threadService.live(thread.id).turn).toBeUndefined()
  expect((await threadService.listThreads(thread.cwd, undefined)).data).toEqual([])
})

test('a late exact start tracks a new turn after the previous turn was stored', async () => {
  const { threadService, failTurn, emit, setHistory } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'first', [], {}, 'first')
  const completed = { ...turn, status: 'completed' }
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: completed } })
  setHistory(() => ({ data: [completed], nextCursor: null }))
  expect((await threadService.getThreadHistory(thread.cwd, thread.id)).live.storedTurnId).toBe(turn.id)

  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'second', [], {}, 'second'))
    .rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  emit({ method: 'turn/started', params: {
    threadId: thread.id,
    turn: { ...turn, id: 'next', items: [{ type: 'userMessage', clientId: 'second' }] },
  } })

  await expect(threadService.messageReceipt(thread.cwd, 'second')).resolves.toMatchObject({
    turnId: 'next', live: { turnReceiptId: 'second', turn: { id: 'next', status: 'inProgress' } },
  })
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'third', [], {}, 'third'))
    .rejects.toMatchObject({ code: 'replyRunning' })
})

test.each(['history', 'late response'])('Codex applies a completed follow-up recovered from %s', async (source) => {
  const { threadService, emit, setHistory, failTurn, respondLate } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'first', [], {}, 'first')
  const first = { ...turn, status: 'completed' }
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: first } })
  setHistory(() => ({ data: [first], nextCursor: null }))
  expect((await threadService.getThreadHistory(thread.cwd, thread.id)).live.storedTurnId).toBe(first.id)

  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'second', [], {}, 'second'))
    .rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  const second = { id: 'second-turn', status: 'completed', items: [
    { id: 'input', type: 'userMessage', clientId: 'second' },
    { id: 'reply', type: 'agentMessage', text: 'Finished reply' },
  ] }
  if (source === 'history') setHistory(() => ({ data: [second, first], nextCursor: null }))
  else respondLate({ result: { turn: second } })

  await expect(threadService.messageReceipt(thread.cwd, 'second')).resolves.toMatchObject({
    turnId: second.id, live: { turnReceiptId: 'second', turn: {
      id: second.id, status: 'completed', messages: expect.arrayContaining([{ id: 'reply', role: 'assistant', text: 'Finished reply' }]),
    } },
  })
})

test('Codex confirms an exact history match without restarting and keeps a running match stoppable', async () => {
  const { threadService, requestMethods, failTurn, setHistory } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'original', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  setHistory(() => ({
    data: [
      { ...turn, id: 'different', items: [{ type: 'userMessage', clientId: 'different-receipt' }] },
      { ...turn, items: [{ type: 'userMessage', clientId: 'uncertain' }] },
    ],
    nextCursor: null,
  }))
  failTurn(undefined)
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'follow-up', [], {}, 'early')).rejects.toMatchObject({
    code: 'replyRunning',
  })
  expect(requestMethods().filter((method) => method === 'turn/start')).toHaveLength(1)
  await expect(threadService.messageReceipt(thread.cwd, 'uncertain')).resolves.toMatchObject({
    turnId: turn.id, live: { turnReceiptId: 'uncertain', turn: { id: turn.id, status: 'inProgress' } },
  })
  await threadService.interruptThread(thread.cwd, thread.id, turn.id)
  expect(requestMethods().at(-1)).toBe('turn/interrupt')
  setHistory(() => ({
    data: [{ ...turn, status: 'completed', items: [{ type: 'userMessage', clientId: 'uncertain' }] }], nextCursor: null,
  }))
  expect(await threadService.getThreadHistory(thread.cwd, thread.id)).toMatchObject({
    turns: [{ id: turn.id, status: 'completed' }], live: { storedTurnId: turn.id },
  })
  await expect(threadService.messageReceipt(thread.cwd, 'uncertain')).resolves.toMatchObject({
    live: { storedTurnId: turn.id, turnReceiptId: 'uncertain' },
  })
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'follow-up', [], {}, 'next')).resolves.toMatchObject({
    turnId: turn.id,
  })
})

test('fresh Codex threads reconcile an exact terminal turn once its native history is available', async () => {
  const { threadService, setHistory } = await setup()
  const sent = await threadService.sendMessage(thread.cwd, undefined, 'first message', [], {}, 'first')
  setHistory(() => { throw new CodexRequestError('thread not loaded: ' + thread.id) })
  expect(await threadService.getThreadHistory(thread.cwd, sent.thread.id)).toMatchObject({
    turns: [], live: { turn: { id: sent.turnId, status: 'inProgress' } },
  })

  setHistory(() => ({
    data: [
      { ...turn, id: 'unrelated', status: 'completed' },
      { ...turn, status: 'inProgress' },
    ],
    nextCursor: null,
  }))
  expect((await threadService.getThreadHistory(thread.cwd, sent.thread.id)).live.turn?.status).toBe('inProgress')

  setHistory(() => ({ data: [{ ...turn, status: 'interrupted' }], nextCursor: null }))
  expect(await threadService.getThreadHistory(thread.cwd, sent.thread.id)).toMatchObject({
    turns: [{ id: sent.turnId, status: 'interrupted' }],
    live: { turnReceiptId: 'first', storedTurnId: sent.turnId },
  })
})

test('a late Codex start preserves messages recovered from history', async () => {
  const { threadService, emit, failTurn, setHistory } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'original', [], {}, 'original')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  setHistory(() => ({
    data: [{ ...turn, items: [
      { type: 'userMessage', id: 'input', clientId: 'original' },
      { type: 'agentMessage', id: 'output', text: 'Recovered prefix' },
    ] }],
    nextCursor: null,
  }))
  await threadService.messageReceipt(thread.cwd, 'original')
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  emit({ method: 'item/agentMessage/delta', params: {
    threadId: thread.id, turnId: turn.id, itemId: 'output', delta: ' and suffix',
  } })
  expect(threadService.live(thread.id).turn?.messages).toMatchObject([
    { id: 'input' }, { id: 'output', text: 'Recovered prefix and suffix' },
  ])
})

test('history and late notifications for a previous turn preserve a newer turn and its approval', async () => {
  const { threadService, emit, setHistory } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'original', [], {}, 'original')
  const completed = { ...turn, status: 'completed' }
  const later = { ...turn, id: 'later' }
  const reading = Promise.withResolvers<void>()
  const page = Promise.withResolvers<{ data: object[]; nextCursor: null }>()
  setHistory(() => {
    reading.resolve()
    return page.promise
  })
  const request = threadService.getThreadHistory(thread.cwd, thread.id)
  await reading.promise
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: completed } })
  emit({ method: 'turn/started', params: { threadId: thread.id, turn: later } })
  emit({ id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: thread.id, itemId: 'command' } })
  const live = threadService.live(thread.id)

  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: completed } })
  page.resolve({ data: [completed], nextCursor: null })
  expect((await request).live).toBe(live)
  expect(live.turn?.id).toBe(later.id)
  expect(live.approvals).toHaveLength(1)

  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...later, status: 'completed' } } })
  const latest = threadService.live(thread.id)
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: completed } })
  expect(threadService.live(thread.id)).toBe(latest)
})

test('a history read started before completion preserves the terminal notification', async () => {
  const { threadService, emit, setHistory } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'original', [], {}, 'original')
  const reading = Promise.withResolvers<void>()
  const page = Promise.withResolvers<{ data: object[]; nextCursor: null }>()
  setHistory(() => {
    reading.resolve()
    return page.promise
  })

  const request = threadService.getThreadHistory(thread.cwd, thread.id)
  await reading.promise
  emit({ method: 'turn/completed', params: {
    threadId: thread.id, turn: {
      ...turn, status: 'completed', items: [{ type: 'agentMessage', id: 'output', text: 'Final reply' }],
    },
  } })
  const completed = threadService.live(thread.id)
  page.resolve({ data: [turn], nextCursor: null })
  expect((await request).live).toBe(completed)
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  expect(threadService.live(thread.id)).toBe(completed)
  expect(completed.turn).toMatchObject({ status: 'completed', messages: [{ id: 'output', text: 'Final reply' }] })
})

test('only native history for the same turn can replace a failure caused by disconnect', async () => {
  const { threadService, disconnect, setHistory } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'original', [], {}, 'original')
  disconnect()
  const failed = threadService.live(thread.id)
  expect(failed.turn).toMatchObject({ id: turn.id, status: 'failed', error: 'Agent process exited' })

  const finished = {
    ...turn, status: 'completed', items: [{ type: 'agentMessage', id: 'output', text: 'Final reply' }],
  }
  setHistory(() => ({ data: [{ ...finished, id: 'unrelated' }, turn], nextCursor: null }))
  expect((await threadService.getThreadHistory(thread.cwd, thread.id)).live).toBe(failed)

  setHistory(() => ({ data: [finished], nextCursor: null }))
  const { live, turns } = await threadService.getThreadHistory(thread.cwd, thread.id)
  expect(turns[0]).toMatchObject({ id: turn.id, status: 'completed', messages: [{ id: 'output', text: 'Final reply' }] })
  expect(turns[0]?.error).toBeUndefined()
  expect(live.turn).toBeUndefined()
  await expect(threadService.messageReceipt(thread.cwd, 'original')).resolves.toMatchObject({
    live: { turnReceiptId: 'original', storedTurnId: turn.id },
  })
})

test('Codex history releases the completed runtime body and late notifications keep it released', async () => {
  const { threadService, emit, setHistory } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'original', [], {}, 'original')
  const prefix = { type: 'agentMessage', id: 'output', text: 'Prefix' }
  const completed = { ...turn, status: 'completed', items: [prefix] }
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: completed } })
  setHistory(() => ({ data: [], nextCursor: null }))
  const pending = await threadService.getThreadHistory(thread.cwd, thread.id)
  expect(pending.live.turn?.messages[0]?.text).toBe(prefix.text)

  setHistory(() => ({ data: [{ ...completed, items: [{ ...prefix, text: 'Prefix and final answer' }] }], nextCursor: null }))
  const history = await threadService.getThreadHistory(thread.cwd, thread.id)
  expect(history.turns[0]?.messages[0]?.text).toBe('Prefix and final answer')
  expect(history.live).toMatchObject({ storedTurnId: turn.id, turnReceiptId: 'original' })
  expect(history.live.turn).toBeUndefined()
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: completed } })
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  expect(threadService.live(thread.id)).toBe(history.live)
})

test('concurrent receipt reads confirm a completed Codex turn from history with one lookup', async () => {
  const { threadService, requestMethods, failTurn, setHistory } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'original', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  setHistory(() => ({
    data: [{ ...turn, status: 'completed', items: [{ type: 'userMessage', clientId: 'uncertain' }] }], nextCursor: null,
  }))
  const [first, second] = await Promise.all([
    threadService.messageReceipt(thread.cwd, 'uncertain'),
    threadService.messageReceipt(thread.cwd, 'uncertain'),
  ])
  expect(first).toMatchObject({ turnId: turn.id, live: { turn: { status: 'completed' } } })
  expect(second).toEqual(first)
  expect(requestMethods().filter((method) => method === 'thread/turns/list')).toHaveLength(1)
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
  expect(requests.slice(-2)).toMatchObject([
    { method: 'thread/turns/list', params: { limit: 25 } },
    { method: 'thread/turns/list', params: { limit: 25, cursor: 'older' } },
  ])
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
  const { threadService, failTurn, respondLate, expectUnmanaged } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, undefined, 'sample', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  respondLate({ error: new CodexRequestError('Rejected after the deadline') })
  await expect(threadService.messageReceipt(thread.cwd, 'uncertain')).rejects.toThrow('Rejected after the deadline')
  expectUnmanaged(thread.id)
  failTurn(undefined)
  expect((await threadService.sendMessage(thread.cwd, thread.id, 'another message', [], {}, 'new')).live.turn?.id).toBe(turn.id)
})

test('a late Codex success confirms the original receipt without regressing a completed turn', async () => {
  const { threadService, failTurn, respondLate, emit } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'first', [], {}, 'original')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  respondLate({ result: { turn } })
  const result = await threadService.messageReceipt(thread.cwd, 'original')
  expect(result).toMatchObject({ turnId: turn.id, live: { turnReceiptId: 'original', turn: { status: 'inProgress' } } })

  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
  const completed = threadService.live(thread.id)
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  expect(threadService.live(thread.id)).toBe(completed)
  failTurn(undefined)
  await expect(threadService.sendMessage(thread.cwd, thread.id, 'next', [], {}, 'next')).resolves.toMatchObject({ turnId: turn.id })
})

test('a running turn keeps its receipt while old completed receipts are evicted', async () => {
  const { threadService, emit } = await setup()
  await threadService.sendMessage(thread.cwd, thread.id, 'running', [], {}, 'running-receipt')
  for (let index = 0; index < 258; index++) {
    const threadId = 'finished-' + index
    await threadService.sendMessage(thread.cwd, threadId, 'finished', [], {}, threadId)
    emit({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } })
  }
  await expect(threadService.messageReceipt(thread.cwd, 'finished-0')).rejects.toMatchObject({ code: 'messageReceiptMissing' })
  await expect(threadService.messageReceipt(thread.cwd, 'running-receipt')).resolves.toMatchObject({
    turnId: turn.id, live: { turnReceiptId: 'running-receipt' },
  })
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
