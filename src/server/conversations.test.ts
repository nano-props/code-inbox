import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ActivityItem } from '#/shared/chat.ts'
import { openAttachmentStore } from '#/server/attachments.ts'
import { CodexRequestError } from '#/server/codex.ts'
import type { Codex } from '#/server/codex.ts'
import { conversations } from '#/server/conversations.ts'
import type { ConversationEvent } from '#/server/conversations.ts'

const thread = { id: 'thread', cwd: '/workspace', preview: '', updatedAt: 0 }
const turn = { id: 'turn', status: 'inProgress', items: [] }
let temporary: string | undefined

async function setup() {
  temporary = await mkdtemp(join(tmpdir(), 'inbox-conversation-'))
  const storage = await openAttachmentStore(join(temporary, 'uploads'), 8192)
  const listeners: Codex['listeners'] = new Set()
  const methods: string[] = []
  const requests: { method: string; params: object }[] = []
  let readError: Error | undefined
  let turnError: Error | undefined
  let turnStarted: (() => void) | undefined
  let lateRejection: ((error: CodexRequestError) => void) | undefined
  let sandbox = { type: 'workspaceWrite' }
  const chat = conversations({
    listeners,
    reply() {},
    async request<T>(method: string, params: object, onLateRejection?: (error: CodexRequestError) => void) {
      methods.push(method)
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
        const id = 'threadId' in params ? params.threadId : thread.id
        return { thread: { ...thread, id, model: 'first', modelProvider: 'custom', reasoningEffort: 'medium' }, sandbox } as T
      }
      if (method === 'thread/turns/list') {
        return { data: [{ ...turn, status: 'completed' }], nextCursor: null } as T
      }
      if (method === 'thread/list') {
        return { data: [], nextCursor: null } as T
      }
      if (['thread/name/set', 'thread/archive', 'thread/unarchive', 'thread/delete'].includes(method)) {
        return {} as T
      }
      if (method === 'turn/start') {
        lateRejection = onLateRejection
        turnStarted?.()
        if (turnError) throw turnError
        if ('sandboxPolicy' in params && params.sandboxPolicy) sandbox = params.sandboxPolicy as typeof sandbox
        return { turn } as T
      }
      throw new Error('Unexpected request ' + method)
    },
  }, storage)
  return {
    chat, methods, requests,
    failRead: (error: Error) => { readError = error },
    failTurn: (error: Error | undefined) => { turnError = error },
    rejectLate: (error: CodexRequestError) => lateRejection?.(error),
    onTurnStart: (notify: () => void) => { turnStarted = notify },
    emit(packet: Parameters<Codex['reply']>[0]) {
      for (const listener of listeners) listener(packet)
    },
  }
}

afterEach(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true })
})

test('history distinguishes unavailable conversations from an App Server failure', async () => {
  const { chat, failRead } = await setup()
  for (const message of ['thread not loaded: thread', 'invalid thread id: invalid length']) {
    failRead(new CodexRequestError(message))
    await expect(chat.history(thread.cwd, thread.id)).rejects.toMatchObject({ code: 'threadNotFound', status: 404 })
  }
  const failure = new Error('Codex did not respond to thread/read')
  failRead(failure)
  await expect(chat.history(thread.cwd, thread.id)).rejects.toBe(failure)
})

test('conversation mutations notify only their workspace, including stored threads without a runtime', async () => {
  const { chat, emit } = await setup()
  const updates: ConversationEvent[] = []
  const unrelated: ConversationEvent[] = []
  const unsubscribe = chat.subscribe(thread.cwd, (event) => updates.push(event))
  chat.subscribe('/other-workspace', (event) => unrelated.push(event))

  const rename = await chat.rename(thread.cwd, thread.id, 'Updated title')
  const archive = await chat.changeThread(thread.cwd, thread.id, 'archive')
  emit({ method: 'thread/archived', params: { threadId: thread.id } })
  const restore = await chat.changeThread(thread.cwd, thread.id, 'unarchive')
  const remove = await chat.changeThread(thread.cwd, thread.id, 'delete')
  unsubscribe()
  await chat.rename(thread.cwd, thread.id, 'After disconnect')

  expect(updates).toEqual([rename, archive, restore, remove])
  expect(updates.map((event) => 'revision' in event && event.revision)).toEqual([1, 2, 3, 4])
  expect(unrelated).toEqual([])
})

test('a rename publishes once when Codex also reports the name change', async () => {
  const { chat, emit } = await setup()
  await chat.send(thread.cwd, thread.id, 'hello')
  const updates: ConversationEvent[] = []
  chat.subscribe(thread.cwd, (event) => updates.push(event))
  const renamed = await chat.rename(thread.cwd, thread.id, 'Updated title')
  emit({ method: 'thread/name/updated', params: { threadId: thread.id, threadName: 'Updated title' } })
  expect(renamed).toEqual({ type: 'threadRenamed', threadId: thread.id, name: 'Updated title', revision: 1 })
  expect(updates).toEqual([renamed])
})

test('approvals resolve once and only turn boundaries invalidate the thread list', async () => {
  const { chat, emit } = await setup()
  const updates: ConversationEvent[] = []
  chat.subscribe(thread.cwd, (event) => updates.push(event))
  await chat.send(thread.cwd, thread.id, 'hello')
  const params = { threadId: thread.id, itemId: 'command' }
  emit({ id: 1, method: 'item/commandExecution/requestApproval', params })
  chat.decide(thread.cwd, thread.id, '1', true)
  const resolved = chat.live(thread.id)
  const eventCount = updates.length
  emit({ method: 'serverRequest/resolved', params: { threadId: thread.id, requestId: 1 } })
  expect(chat.live(thread.id)).toBe(resolved)
  expect(updates).toHaveLength(eventCount)
  expect(updates.filter(({ type }) => type === 'threadListInvalidated')).toHaveLength(1)

  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
  expect(updates.filter(({ type }) => type === 'threadListInvalidated')).toHaveLength(2)
})

test('model catalogs follow workspace configuration and include all picker-visible pages', async () => {
  const { chat, requests } = await setup()
  expect(await chat.models(thread.cwd)).toEqual({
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
  const { chat, emit } = await setup()
  const activeId = 'active'
  await chat.send(thread.cwd, activeId, 'still running')
  emit({ id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: activeId, itemId: 'command' } })

  for (let index = 0; index <= 128; index++) {
    const id = 'completed-' + index
    await chat.send(thread.cwd, id, 'finish')
    emit({ method: 'turn/completed', params: { threadId: id, turn: { ...turn, status: 'completed' } } })
  }

  expect(chat.live('completed-0')).toEqual({ approvals: [], revision: 0 })
  expect(chat.workspaceFor('completed-0')).toBeUndefined()
  expect(chat.live('completed-1').turn?.status).toBe('completed')
  expect(chat.live('completed-128').turn?.status).toBe('completed')
  expect(chat.live(activeId).turn?.status).toBe('inProgress')
  expect(chat.live(activeId).approvals).toHaveLength(1)
  expect((await chat.history(thread.cwd, 'completed-0')).turns[0]?.status).toBe('completed')
  expect((await chat.send(thread.cwd, 'completed-0', 'resume')).live.turn?.status).toBe('inProgress')
})

test('models and reasoning effort apply to new and resumed threads', async () => {
  const { chat, requests, emit } = await setup()
  const created = await chat.send(thread.cwd, undefined, 'first message', [], { model: 'first', effort: 'low' })
  expect(created.thread).toMatchObject({ model: 'first', reasoningEffort: 'low' })
  expect(requests[0]).toMatchObject({ method: 'thread/start', params: { model: 'first' } })
  expect(requests[1]).toMatchObject({ method: 'turn/start', params: { effort: 'low' } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  const files = [new File(['sample'], 'sample.txt')]
  const updated = await chat.send(thread.cwd, thread.id, 'follow-up', files, { model: 'second', effort: 'high' })
  expect(updated.thread).toMatchObject({ id: thread.id, model: 'second', reasoningEffort: 'high' })
  expect(requests.at(-1)).toMatchObject({ method: 'turn/start', params: { threadId: thread.id, model: 'second', effort: 'high' } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  const inherited = await chat.send(thread.cwd, thread.id, 'same configuration')
  expect(inherited.thread.reasoningEffort).toBe('medium')
  expect(requests.at(-1)).toMatchObject({ method: 'turn/start', params: { effort: 'medium' } })
})

test('each approval mode sets permissions and can restore the workspace sandbox', async () => {
  const { chat, requests, emit } = await setup()
  await chat.send(thread.cwd, undefined, 'no prompts', [], { approvalPolicy: 'never' })
  expect(requests[0]).toMatchObject({ method: 'thread/start', params: { sandbox: 'workspace-write', approvalPolicy: 'never' } })
  expect(requests[1]).toMatchObject({ method: 'turn/start', params: { approvalPolicy: 'never' } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  await chat.send(thread.cwd, thread.id, 'full access', [], { sandbox: 'danger-full-access' })
  expect(requests.at(-2)).toMatchObject({ method: 'thread/resume', params: { sandbox: 'danger-full-access', approvalPolicy: 'never' } })
  expect(requests.at(-1)).toMatchObject({
    method: 'turn/start', params: { sandboxPolicy: { type: 'dangerFullAccess' }, approvalPolicy: 'never' },
  })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })

  await chat.send(thread.cwd, thread.id, 'ask again', [new File(['sample'], 'sample.txt')])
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
  const { chat, emit } = await setup()
  await chat.send(thread.cwd, undefined, 'sample')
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
  expect(chat.live(thread.id).approvals).toEqual([
    { id: '1', kind: 'runCommand', command: 'ls', cwd: '/workspace/subdirectory' },
    { id: '2', kind: 'changeFiles', grantRoot: '/workspace/docs', changes: [
      { path: '/workspace/docs/old.txt', kind: 'update', movePath: '/workspace/docs/new.txt' },
    ] },
  ])
})

test('a rejection releases attachments, and a full quota rejects before starting another thread', async () => {
  const { chat, methods, failTurn } = await setup()
  const files = [new File(['sample'], 'sample.txt')]
  failTurn(new CodexRequestError('Rejected'))
  await expect(chat.send(thread.cwd, undefined, '', files)).rejects.toThrow('Rejected')
  expect(chat.workspaceFor(thread.id)).toBeUndefined()
  failTurn(undefined)
  await chat.send(thread.cwd, undefined, '', files)
  await expect(chat.send(thread.cwd, undefined, '', files)).rejects.toMatchObject({ code: 'attachmentStorageFull' })
  expect(methods).toEqual(['thread/start', 'turn/start', 'thread/start', 'turn/start'])
})

test('a message receipt recovers a turn announced before a lost response and deduplicates concurrent sends', async () => {
  const { chat, methods, failTurn, onTurnStart, emit } = await setup()
  failTurn(new Error('No RPC response'))
  onTurnStart(() => emit({
    method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } },
  }))
  const args = [thread.cwd, undefined, 'sample', [], {}, 'first-receipt'] as const
  const [first, duplicate] = await Promise.all([chat.send(...args), chat.send(...args)])
  expect(first.turnId).toBe(turn.id)
  expect(first.live.turn?.status).toBe('completed')
  expect(first.live.turnReceiptId).toBe('first-receipt')
  expect(duplicate).toEqual(first)
  expect(await chat.messageReceipt(thread.cwd, 'first-receipt')).toEqual(first)
  expect(methods).toEqual(['thread/start', 'turn/start'])
  emit({ method: 'turn/started', params: { threadId: thread.id, turn: { ...turn, id: 'another-turn' } } })
  const receipt = await chat.messageReceipt(thread.cwd, 'first-receipt')
  expect(receipt.turnId).toBe(turn.id)
  expect(receipt.live.turn?.id).toBe('another-turn')
  expect(receipt.live.turnReceiptId).toBeUndefined()
})

test('checking an unconfirmed or missing receipt never starts another turn', async () => {
  const { chat, methods, failTurn, emit } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(chat.send(thread.cwd, undefined, 'sample', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  for (const id of ['uncertain', 'missing']) {
    await expect(chat.messageReceipt(thread.cwd, id)).rejects.toMatchObject({ code: 'messageDeliveryUnknown' })
  }
  await expect(chat.send(thread.cwd, thread.id, 'another message', [], {}, 'second')).rejects.toMatchObject({
    code: 'previousMessageUnconfirmed',
  })
  expect(methods).toEqual(['thread/start', 'turn/start', 'thread/read'])
  emit({ method: 'turn/started', params: { threadId: thread.id, turn } })
  expect(await chat.messageReceipt(thread.cwd, 'uncertain')).toMatchObject({ turnId: turn.id, live: { turn: { id: turn.id } } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
  failTurn(undefined)
  await chat.send(thread.cwd, thread.id, 'another message', [], {}, 'third')
  expect(methods.slice(-3)).toEqual(['thread/read', 'thread/resume', 'turn/start'])
})

test('a late Codex rejection resolves the receipt and releases the conversation', async () => {
  const { chat, failTurn, rejectLate } = await setup()
  failTurn(new Error('No RPC response'))
  await expect(chat.send(thread.cwd, undefined, 'sample', [], {}, 'uncertain')).rejects.toMatchObject({
    code: 'messageDeliveryUnknown',
  })
  rejectLate(new CodexRequestError('Rejected after the deadline'))
  await expect(chat.messageReceipt(thread.cwd, 'uncertain')).rejects.toThrow('Rejected after the deadline')
  expect(chat.workspaceFor(thread.id)).toBeUndefined()
  failTurn(undefined)
  expect((await chat.send(thread.cwd, thread.id, 'another message', [], {}, 'new')).live.turn?.id).toBe(turn.id)
})

test('progress streams official summary parts and tool status into the finished turn', async () => {
  const { chat, emit } = await setup()
  await chat.send(thread.cwd, undefined, 'sample')
  const turnParams = { threadId: thread.id, turnId: turn.id }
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
  const activity = chat.live(thread.id).turn?.activity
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
  expect(chat.live(thread.id).turn?.activity).toEqual({
    items: [
      { id: 'reasoning', kind: 'summary', sections: ['Check the project', 'Then run checks'] },
      { ...runningCommand, status: 'completed' },
      { ...runningFiles, status: 'completed' },
    ],
    plan: { steps: [{ step: 'Read the project', status: 'inProgress' }] },
  })
})
