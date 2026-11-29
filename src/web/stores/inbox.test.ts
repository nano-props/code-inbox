import { afterEach, expect, test } from 'bun:test'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { LiveThread, Turn } from '../../shared/chat.ts'
import { AppError } from '../../shared/errors.ts'
import { api } from '../api.ts'
import type { History } from '../api.ts'
import { useInbox } from './inbox.ts'

const originalApi = { ...api }
const workspace = { id: 'work', path: '/work' }
const thread = { id: 'thread', cwd: workspace.path, preview: '', updatedAt: 0 }
const page = { render: () => null }
let inbox: ReturnType<typeof useInbox> | undefined

function turn(id: number, status: Turn['status'] = 'completed'): Turn {
  return { id: String(id), status, messages: [] }
}

function history(first: number, last: number, nextCursor: string | null, live: LiveThread = { revision: 0, approvals: [] }): History {
  return {
    thread, archived: false, nextCursor, live,
    turns: Array.from({ length: last - first + 1 }, (_, index) => turn(last - index)),
  }
}

async function openInbox(read: typeof api.history) {
  const stream = { onopen: () => {}, onmessage: (_event: MessageEvent<string>) => {}, close() {}, addEventListener() {} }
  Object.assign(api, {
    history: read,
    events: () => stream,
    workspaces: async () => ({ workspaces: [workspace], defaultId: workspace.id }),
    threads: async () => ({ data: [thread], nextCursor: null }),
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspaces/:workspaceId', name: 'workspace', component: page },
      { path: '/workspaces/:workspaceId/conversations/:threadId', name: 'conversation', component: page },
    ],
  })
  await router.push({ name: 'conversation', params: { workspaceId: workspace.id, threadId: thread.id } })
  setActivePinia(createPinia())
  const store = useInbox()
  inbox = store
  await store.start(router)
  return { store, stream, router }
}

afterEach(() => {
  inbox?.stop()
  Object.assign(api, originalApi)
})

test('the first SSE connection catches up a turn that completed before subscription', async () => {
  let current = history(1, 0, null, { revision: 1, approvals: [], turn: turn(1, 'inProgress') })
  const { store, stream } = await openInbox(async () => current)
  expect(store.active).toBe(true)
  current = history(1, 1, null, { revision: 2, approvals: [], turn: turn(1) })
  stream.onopen()
  await Bun.sleep(0)
  store.draft = 'follow-up'
  expect(store.canSend).toBe(true)
  expect(store.turns.map(({ id }) => id)).toEqual(['1'])
})

test('an older history response cannot overwrite a newer stream snapshot', async () => {
  const late = Promise.withResolvers<History>()
  const { store, stream } = await openInbox(() => late.promise)
  stream.onmessage(new MessageEvent('message', {
    data: JSON.stringify({ threadId: thread.id, live: { revision: 9, approvals: [], turn: turn(1) } }),
  }))
  late.resolve(history(1, 1, null, { revision: 8, approvals: [], turn: turn(1, 'inProgress') }))
  await Bun.sleep(0)
  expect(store.live.revision).toBe(9)
  expect(store.active).toBe(false)
})

test('an evicted completion in the event stream reloads the stored turn', async () => {
  let current = history(1, 0, null, { revision: 1, approvals: [], turn: turn(1, 'inProgress') })
  const { store, stream } = await openInbox(async () => current)
  expect(store.active).toBe(true)
  current = history(1, 1, null)
  stream.onmessage(new MessageEvent('message', {
    data: JSON.stringify({ threadId: thread.id, live: { revision: 2, approvals: [] } }),
  }))
  await Bun.sleep(0)
  expect(store.active).toBe(false)
  expect(store.allTurns.map(({ id, status }) => ({ id, status }))).toEqual([{ id: '1', status: 'completed' }])
})

test('sending applies remote downgrades and requires a local selection for full access', async () => {
  const stored = new Map<string, string>()
  let blockWrites = false
  const browser = new EventTarget()
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (blockWrites) throw new Error('Quota exceeded')
        stored.set(key, value)
      },
      removeItem: (key: string) => stored.delete(key),
    },
  })
  try {
    const { store } = await openInbox(async () => history(1, 0, null))
    const key = 'code-inbox.approval-mode.' + workspace.id
    const requests: unknown[] = []
    api.send = async (_workspace, _text, _id, _files, options) => {
      requests.push(options)
      return { thread, live: { revision: 0, approvals: [] } }
    }
    store.draft = 'sandboxed draft'
    stored.set(key, 'full-access')
    await store.send()
    expect(store.approvalMode).toBe('on-request')
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'on-request' })

    store.setApprovalMode('full-access')
    store.draft = 'explicit full access'
    await store.send()
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access' })

    // Storage can already contain the second write when the first event is delivered.
    for (const newValue of [null, 'full-access']) {
      browser.dispatchEvent(Object.assign(new Event('storage'), { storageArea: localStorage, key, newValue }))
    }
    expect(store.approvalMode).toBe('on-request')
    store.draft = 'after rapid remote changes'
    await store.send()
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'on-request' })

    store.setApprovalMode('full-access')
    store.draft = 'downgraded remotely'
    stored.delete(key)
    await store.send()
    expect(store.approvalMode).toBe('on-request')
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'on-request' })

    blockWrites = true
    store.setApprovalMode('never')
    expect(store.error).toMatchObject({ code: 'approvalModeNotSaved' })
    store.draft = 'local mode only'
    await store.send()
    expect(store.approvalMode).toBe('never')
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'never' })
  } finally {
    inbox?.stop()
    inbox = undefined
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('an unconfirmed draft checks the original receipt on retry instead of sending again', async () => {
  const { store } = await openInbox(async () => history(1, 0, null))
  const receipts: string[] = []
  const lookups: string[] = []
  api.send = async (_workspace, text, _id, _files, _options, receipt) => {
    if (text === 'edited') throw new AppError('previousMessageUnconfirmed')
    if (!receipt) throw new Error('Missing receipt')
    receipts.push(receipt)
    throw new AppError('messageDeliveryUnknown')
  }
  api.messageReceipt = async (_workspace, receipt) => {
    lookups.push(receipt)
    if (lookups.length === 1) throw new AppError('messageDeliveryUnknown')
    return { thread, live: { revision: 0, approvals: [] } }
  }
  store.draft = 'sample'
  await store.send()
  expect(store.draft).toBe('sample')
  store.draft = 'edited'
  await store.send()
  expect(store.error).toMatchObject({ code: 'previousMessageUnconfirmed' })
  store.draft = 'sample'
  await store.send()
  expect(store.draft).toBe('sample')
  await store.send()
  expect(receipts).toHaveLength(1)
  expect(receipts[0]).toMatch(/^[0-9a-f]{32}$/)
  expect(lookups).toEqual([receipts[0], receipts[0]])
  expect(store.draft).toBe('')
})

test('reconnect replaces a disjoint history window and its cursor', async () => {
  let current = history(51, 75, 'before-51')
  const { store, stream } = await openInbox(async (_workspace, _thread, cursor) => {
    if (!cursor) return current
    expect(cursor).toBe('before-78')
    return history(53, 77, 'before-53')
  })
  stream.onopen()
  await Bun.sleep(0)
  current = history(78, 102, 'before-78')
  stream.onopen()
  await Bun.sleep(0)
  await store.loadEarlier()
  expect(store.turns.map(({ id }) => id)).toEqual(history(53, 102, null).turns.toReversed().map(({ id }) => id))
  expect(store.turnCursor).toBe('before-53')
})

test('reconnect keeps already-loaded older history when the pages overlap', async () => {
  let current = history(26, 50, 'before-26')
  const { store, stream } = await openInbox(async (_workspace, _thread, cursor) => {
    if (!cursor) return current
    expect(cursor).toBe('before-26')
    return history(1, 25, null)
  })
  stream.onopen()
  await Bun.sleep(0)
  await store.loadEarlier()
  current = history(28, 52, 'before-28')
  stream.onopen()
  await Bun.sleep(0)
  expect(store.turns.map(({ id }) => id)).toEqual(history(1, 52, null).turns.toReversed().map(({ id }) => id))
  expect(store.turnCursor).toBeNull()
})

test('a failed send restores its draft even after navigating to a different draft', async () => {
  const sent = Promise.withResolvers<Awaited<ReturnType<typeof api.send>>>()
  api.send = (_workspace, _text, _threadId, _files, generation) => {
    expect(generation).toEqual({ model: 'second', effort: 'high', approvalPolicy: 'on-request' })
    return sent.promise
  }
  const { store, router } = await openInbox(async () => history(1, 0, null))
  const attachment = new File(['sample'], 'sample.txt')
  store.draftGeneration = { model: 'second', effort: 'high' }
  store.draft = '  first draft  '
  store.attachFiles([attachment])
  const sending = store.send()
  await router.push({ name: 'workspace', params: { workspaceId: workspace.id } })
  store.draft = 'another draft'
  expect(store.draftGeneration).toEqual({})
  sent.reject(new Error('send failed'))
  await sending
  expect(store.draft).toBe('another draft')
  await router.push({ name: 'conversation', params: { workspaceId: workspace.id, threadId: thread.id } })
  expect(store.draft).toBe('  first draft  ')
  expect(store.draftFiles).toEqual([attachment])
  expect(store.draftGeneration).toEqual({ model: 'second', effort: 'high' })
})
