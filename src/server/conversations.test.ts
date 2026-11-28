import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ActivityItem } from '../shared/chat.ts'
import { openAttachmentStore } from './attachments.ts'
import { CodexRequestError } from './codex.ts'
import type { Codex } from './codex.ts'
import { conversations } from './conversations.ts'

const thread = { id: 'thread', cwd: '/workspace', preview: '', updatedAt: 0 }
const turn = { id: 'turn', status: 'inProgress', items: [] }
let temporary: string | undefined

async function setup() {
  temporary = await mkdtemp(join(tmpdir(), 'inbox-conversation-'))
  const storage = await openAttachmentStore(join(temporary, 'uploads'), 8192)
  const listeners: Codex['listeners'] = new Set()
  const methods: string[] = []
  let turnError: Error | undefined
  const chat = conversations({
    listeners,
    reply() {},
    async request<T>(method: string) {
      methods.push(method)
      if (method === 'thread/start') return { thread } as T
      if (method === 'turn/start') {
        if (turnError) throw turnError
        return { turn } as T
      }
      throw new Error('Unexpected request ' + method)
    },
  }, storage)
  return {
    chat, methods,
    failTurn: (error: Error | undefined) => { turnError = error },
    emit(packet: Parameters<Codex['reply']>[0]) {
      for (const listener of listeners) listener(packet)
    },
  }
}

afterEach(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true })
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
  failTurn(undefined)
  await chat.send(thread.cwd, undefined, '', files)
  await expect(chat.send(thread.cwd, undefined, '', files)).rejects.toMatchObject({ code: 'attachmentStorageFull' })
  expect(methods).toEqual(['thread/start', 'turn/start', 'thread/start', 'turn/start'])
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
