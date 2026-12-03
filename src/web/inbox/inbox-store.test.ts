import { afterEach, expect, jest, test } from 'bun:test'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { RouteLocationRaw } from 'vue-router'
import type { Approval, LiveThread, ThreadEvent, ThreadHistory, Turn } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'
import { api } from '#/web/api-client.ts'
import { inboxRouteRecords, showsChat } from '#/web/inbox/inbox-routes.ts'
import { storageKeys } from '#/web/browser-storage.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'

const originalApi = { ...api }
const workspace = { id: 'work', path: '/work' }
const thread = { backend: 'codex' as const, id: 'thread', cwd: workspace.path, preview: '', updatedAt: 0 }
const page = { render: () => null }
let inbox: ReturnType<typeof useInbox> | undefined

function turn(id: number, status: Turn['status'] = 'completed'): Turn {
  return { id: String(id), status, messages: [] }
}

function history(first: number, last: number, nextCursor: string | null, live: LiveThread = { revision: 0, approvals: [] }): ThreadHistory {
  return {
    thread, archived: false, nextCursor, live,
    turns: Array.from({ length: last - first + 1 }, (_, index) => turn(last - index)),
  }
}

function mockEventSource() {
  return Object.assign(new EventTarget(), {
    CLOSED: 2,
    readyState: 0,
    onopen: () => {}, onerror: () => {}, onmessage: (_event: MessageEvent<string>) => {},
    close() { this.readyState = this.CLOSED },
    publish(event: ThreadEvent) {
      this.onmessage(new MessageEvent('message', { data: JSON.stringify(event) }))
    },
  })
}

async function openInbox(
  read: typeof api.getThreadHistory,
  initial: RouteLocationRaw = { name: 'thread', params: { backend: 'codex', workspaceId: workspace.id, threadId: thread.id } },
  overrides: Partial<typeof api> = {},
) {
  const streams: ReturnType<typeof mockEventSource>[] = []
  Object.assign(api, {
    getThreadHistory: read,
    subscribeToThreadEvents: () => {
      const stream = mockEventSource()
      streams.push(stream)
      return stream
    },
    workspaces: async () => ({ workspaces: [workspace], defaultId: workspace.id }),
    backendAvailability: async () => ({ codex: true, opencode: true, devin: true }),
    listThreads: async () => ({ data: [thread], nextCursor: null }),
    ...overrides,
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: inboxRouteRecords(page),
  })
  await router.push(initial)
  setActivePinia(createPinia())
  const store = useInbox()
  inbox = store
  await store.start(router)
  return { store, stream: streams[0]!, streams, router }
}

async function openConnectedInbox(...args: Parameters<typeof openInbox>) {
  const opened = await openInbox(...args)
  opened.stream.onopen()
  await Promise.resolve()
  return opened
}

afterEach(() => {
  inbox?.stop()
  Object.assign(api, originalApi)
})

const commandApproval: Approval = {
  id: 'command-approval',
  kind: 'runCommand',
  options: [{ id: 'accept', kind: 'allow_once' }, { id: 'decline', kind: 'reject_once' }],
}
const waitingApproval: LiveThread = { revision: 1, turn: turn(1, 'inProgress'), approvals: [commandApproval] }

test('an approval stays locked across navigation and until live state catches up', async () => {
  const reply = Promise.withResolvers<{ ok: true }>()
  const decideApproval = jest.fn(() => reply.promise)
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null, waitingApproval), undefined, { decideApproval })
  const submitting = store.decideApproval(commandApproval.id, 'accept')

  await store.openDraft()
  await store.openThread(thread.id)
  expect(store.approvalDecision(commandApproval.id)).toMatchObject({ phase: 'submitting', optionId: 'accept' })
  await store.decideApproval(commandApproval.id, 'decline')
  expect(decideApproval).toHaveBeenCalledTimes(1)

  reply.resolve({ ok: true })
  await submitting
  expect(store.approvalDecision(commandApproval.id)?.phase).toBe('submitted')
  stream.publish({ type: 'live', threadId: thread.id, live: { ...waitingApproval, revision: 2, approvals: [] } })
  expect(store.approvalDecision(commandApproval.id)).toBeUndefined()
  expect(store.live.approvals).toEqual([])
})

test('an unconfirmed approval stays locked until the page reloads or live state resolves it', async () => {
  const decideApproval = jest.fn(async () => { throw new AppError('networkError') })
  const read = async () => history(1, 0, null, waitingApproval)
  const { store } = await openConnectedInbox(read, undefined, { decideApproval })
  await store.decideApproval(commandApproval.id, 'accept')
  await store.refreshThreadHistory()
  await store.decideApproval(commandApproval.id, 'decline')
  expect(decideApproval).toHaveBeenCalledTimes(1)
  expect(store.approvalDecision(commandApproval.id)?.phase).toBe('unconfirmed')

  store.stop()
  const { store: reloaded } = await openConnectedInbox(read)
  expect(reloaded.approvalDecision(commandApproval.id)).toBeUndefined()
  expect(reloaded.live.approvals).toEqual([commandApproval])
})

test('a page reload can clear a submitted approval after a restart without an event stream', async () => {
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null, waitingApproval), undefined, {
    decideApproval: async () => ({ ok: true }),
  })
  stream.onerror()
  await store.decideApproval(commandApproval.id, 'accept')
  expect(store.approvalDecision(commandApproval.id)?.phase).toBe('submitted')

  store.stop()
  const { store: reloaded } = await openInbox(async () => history(1, 0, null))
  expect(reloaded.live.approvals).toEqual([])
  expect(reloaded.approvalDecision(commandApproval.id)).toBeUndefined()
})

function mockStorage(stored = new Map<string, string>(), writesBlocked = () => false) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (writesBlocked()) throw new Error('Quota exceeded')
        stored.set(key, value)
      },
      removeItem: (key: string) => stored.delete(key),
    },
  })
  return () => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

test('startup retries the catalog and waits for the first list before declaring it ready', async () => {
  const listed = Promise.withResolvers<Awaited<ReturnType<typeof api.listThreads>>>()
  const { store, router } = await openInbox(async () => history(1, 0, null), '/', {
    workspaces: async () => { throw new Error('catalog unavailable') },
    listThreads: () => listed.promise,
  })
  expect(store.catalogPhase).toBe('error')
  expect(store.threadsPhase).toBe('idle')
  api.workspaces = async () => ({ workspaces: [workspace], defaultId: workspace.id })
  await store.loadWorkspaces()
  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
  expect(store.catalogPhase).toBe('ready')
  expect(store.catalogError).toBeNull()
  expect(store.threadsPhase).toBe('loading')
  listed.resolve({ data: [], nextCursor: null })
  await Bun.sleep(0)
  expect(store.threadsPhase).toBe('ready')
})

test('workspace switches restore the last thread independently of history loading', async () => {
  const restoreStorage = mockStorage()
  try {
    const other = { id: 'other', path: '/other' }
    const otherThread = { ...thread, id: 'other-thread', cwd: other.path }
    const pendingHistory = Promise.withResolvers<ThreadHistory>()
    const read: typeof api.getThreadHistory = ({ workspaceId }) => workspaceId === workspace.id
      ? pendingHistory.promise
      : Promise.resolve({ ...history(1, 0, null), thread: otherThread })
    const workspaces = async () => ({ workspaces: [workspace, other], defaultId: workspace.id })
    const { store, router } = await openInbox(read, '/workspaces/work/agents/codex/threads', {
      workspaces,
      listThreads: async ({ workspaceId }) => ({ data: [workspaceId === workspace.id ? thread : otherThread], nextCursor: null }),
    })

    await store.openThread(thread.id)
    expect(store.loadingThreadHistory).toBe(true)
    await store.switchWorkspace(other.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/other/agents/codex/threads')
    await store.openThread(otherThread.id)
    await store.switchWorkspace(workspace.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads/thread')

    const interrupted = store.switchWorkspace(other.id)
    await store.switchWorkspace(workspace.id)
    await interrupted
    expect(store.activeWorkspaceId).toBe(workspace.id)

    pendingHistory.resolve(history(1, 0, null))
    await store.switchWorkspace(other.id)
    expect(store.selectedThreadId).toBe(otherThread.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/other/agents/codex/threads/other-thread')
    store.stop()

    const reopened = await openInbox(read, '/', { workspaces })
    expect(reopened.router.currentRoute.value.fullPath).toBe('/workspaces/other/agents/codex/threads/other-thread')
    await reopened.store.switchWorkspace(workspace.id)
    expect(reopened.store.selectedThreadId).toBe(thread.id)
  } finally {
    restoreStorage()
  }
})

test('workspace switches restore the archive only after it is opened', async () => {
  const key = storageKeys.threadNavigation(workspace.id, 'codex')
  const stored = new Map([[key, JSON.stringify({
    list: 'active', activeThreadId: thread.id, archivedThreadId: null,
  })]])
  const navigation = () => JSON.parse(stored.get(key) ?? 'null')
  const restoreStorage = mockStorage(stored)
  try {
    const other = { id: 'other', path: '/other' }
    const { store, router } = await openInbox(
      async () => ({ ...history(1, 0, null), archived: true }),
      '/workspaces/other/agents/codex/threads',
      {
        workspaces: async () => ({ workspaces: [workspace, other], defaultId: workspace.id }),
        listThreads: async (_workspace, _cursor, archived) => ({ data: archived ? [thread] : [], nextCursor: null }),
      },
    )

    await store.switchWorkspace(workspace.id)
    await Bun.sleep(0)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
    expect(store.showArchived).toBe(false)
    expect(store.selectedThreadId).toBeNull()
    expect(store.threads).toEqual([])
    expect(navigation()).toEqual({ list: 'active', activeThreadId: null, archivedThreadId: null })

    await store.setArchiveView(true)
    await store.switchWorkspace(other.id)
    expect(store.showArchived).toBe(false)
    await store.switchWorkspace(workspace.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/archived-threads')
    expect(store.selectedThreadId).toBeNull()

    await store.openThread(thread.id)
    expect(navigation()).toMatchObject({ list: 'archived', archivedThreadId: thread.id })
    await store.switchWorkspace(other.id)
    await store.switchWorkspace(workspace.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/archived-threads/thread')
    expect(store.selectedThreadId).toBe(thread.id)

    await store.setArchiveView(false)
    await store.switchWorkspace(other.id)
    await store.switchWorkspace(workspace.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
    expect(navigation()).toEqual({ list: 'active', activeThreadId: null, archivedThreadId: null })
  } finally {
    restoreStorage()
  }
})

test.each(['active', 'archived'] as const)('returning from the %s thread clears its saved selection after navigation succeeds', async (list) => {
  const archived = list === 'archived'
  const listPath = '/workspaces/work/agents/codex/' + (archived ? 'archived-threads' : 'threads')
  const key = storageKeys.threadNavigation(workspace.id, 'codex')
  const stored = new Map<string, string>()
  const savedId = () => JSON.parse(stored.get(key) ?? '{}')[archived ? 'archivedThreadId' : 'activeThreadId']
  const restoreStorage = mockStorage(stored)
  try {
    const other = { id: 'other', path: '/other' }
    const { store, router } = await openInbox(async () => ({ ...history(1, 0, null), archived }), listPath, {
      workspaces: async () => ({ workspaces: [workspace, other], defaultId: workspace.id }),
      listThreads: async (scope) => ({ data: scope.workspaceId === workspace.id ? [thread] : [], nextCursor: null }),
    })
    await store.openThread(thread.id)
    expect(savedId()).toBe(thread.id)

    const removeGuard = router.beforeEach((to) => to.fullPath !== listPath)
    await store.showThreadList({ forgetThread: true })
    expect(router.currentRoute.value.fullPath).toBe(listPath + '/' + thread.id)
    expect(store.selectedThreadId).toBe(thread.id)
    expect(savedId()).toBe(thread.id)
    removeGuard()

    await store.showThreadList({ forgetThread: true })
    expect(router.currentRoute.value.fullPath).toBe(listPath)
    expect(store.selectedThreadId).toBeNull()
    expect(savedId()).toBeNull()

    await store.switchWorkspace(other.id)
    await store.switchWorkspace(workspace.id)
    expect(router.currentRoute.value.fullPath).toBe(listPath)
    expect(store.selectedThreadId).toBeNull()
  } finally {
    restoreStorage()
  }
})

test('unverified links preserve the last thread and missing saved threads return to the list', async () => {
  const key = storageKeys.threadNavigation(workspace.id, 'codex')
  const stored = new Map([[key, JSON.stringify({
    list: 'active', activeThreadId: thread.id, archivedThreadId: null,
  })]])
  const savedThread = () => JSON.parse(stored.get(key) ?? 'null')?.activeThreadId
  const restoreStorage = mockStorage(stored)
  try {
    const other = { id: 'other', path: '/other' }
    const { store, router } = await openInbox(async (_workspace, id) => {
      if (id === 'wrong') throw new AppError('wrongWorkspace')
      throw new AppError('networkError')
    }, '/workspaces/work/agents/codex/threads/wrong', {
      workspaces: async () => ({ workspaces: [workspace, other], defaultId: workspace.id }),
    })
    expect(store.threadHistoryError).toMatchObject({ code: 'wrongWorkspace' })
    expect(savedThread()).toBe(thread.id)

    await store.switchWorkspace(other.id)
    await store.switchWorkspace(workspace.id)
    await Bun.sleep(0)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads/thread')
    expect(store.threadHistoryError).toMatchObject({ code: 'networkError' })
    expect(savedThread()).toBe(thread.id)

    api.getThreadHistory = async () => { throw new AppError('threadNotFound', 404) }
    await store.refreshThreadHistory()
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
    expect(store.selectedThreadId).toBeNull()
    expect(savedThread()).toBeNull()

    const linked = { ...thread, id: 'linked' }
    const pendingHistory = Promise.withResolvers<ThreadHistory>()
    api.getThreadHistory = () => pendingHistory.promise
    await router.push('/workspaces/work/agents/codex/threads/linked')
    expect(savedThread()).toBeNull()
    pendingHistory.resolve({ ...history(1, 0, null), thread: linked })
    await Bun.sleep(0)
    expect(savedThread()).toBe(linked.id)
  } finally {
    restoreStorage()
  }
})

test('a failed first history request can retry before sending is enabled', async () => {
  const { store } = await openConnectedInbox(async () => { throw new Error('history unavailable') })
  store.draft = 'Follow-up'
  expect(store.threadHistoryPhase).toBe('error')
  expect(store.canSend).toBe(false)
  const read = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => read.promise
  const retry = store.refreshThreadHistory()
  expect(store.loadingThreadHistory).toBe(true)
  read.resolve(history(1, 0, null))
  await retry
  expect(store.canSend).toBe(true)
  expect(store.threadHistoryError).toBeNull()
})

test('a thread outside the current list can retry when returning to the list throws', async () => {
  const read = Promise.withResolvers<ThreadHistory>()
  const { store, router } = await openInbox(() => read.promise)
  const failure = new Error('thread list unavailable')
  router.onError(() => {})
  const removeGuard = router.beforeEach((to) => {
    if (to.name === 'threads') throw failure
  })
  read.resolve({ ...history(1, 0, null), archived: true })
  await Bun.sleep(0)
  expect(store.threadHistoryPhase).toBe('error')
  expect(store.threadHistoryError).toEqual(failure)
  expect(store.error).toBeNull()

  removeGuard()
  await store.refreshThreadHistory()
  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
  expect(store.threadHistoryPhase).toBe('idle')
})

test('loading more threads preserves the visible list and retries the same page after failure', async () => {
  const earlier = { ...thread, id: 'earlier' }
  const page = Promise.withResolvers<Awaited<ReturnType<typeof api.listThreads>>>()
  const cursors: (string | undefined)[] = []
  const { store } = await openInbox(async () => history(1, 0, null), '/workspaces/work/agents/codex/threads', {
    listThreads: async (_workspace, cursor) => {
      cursors.push(cursor)
      return cursor ? page.promise : { data: [thread], nextCursor: 'earlier' }
    },
  })
  const loading = store.loadMoreThreads()
  expect(store.loadMoreThreads()).toBeUndefined()
  expect(store.threads).toEqual([thread])
  expect(store.threadsPhase).toBe('ready')
  page.reject(new Error('older threads unavailable'))
  await loading
  expect(store.loadingMoreThreads).toBe(false)
  expect(store.threads).toEqual([thread])
  expect(store.threadsError?.message).toBe('older threads unavailable')
  expect(store.error).toBeNull()
  expect(cursors).toEqual([undefined, 'earlier'])

  api.listThreads = async (_workspace, cursor) => {
    expect(cursor).toBe('earlier')
    return { data: [earlier], nextCursor: null }
  }
  await store.retryThreadList()
  expect(store.threads).toEqual([thread, earlier])
  expect(store.threadsError).toBeNull()
})

test('a failed refresh keeps the loaded list and reports a retryable list error', async () => {
  const { store } = await openInbox(async () => history(1, 0, null), '/workspaces/work/agents/codex/threads')
  api.listThreads = async () => { throw new Error('thread list unavailable') }
  await store.refreshThreadList()
  expect(store.threads).toEqual([thread])
  expect(store.threadsPhase).toBe('ready')
  expect(store.threadsError?.message).toBe('thread list unavailable')
  expect(store.error).toBeNull()

  const fresh = { ...thread, name: 'Refreshed thread' }
  api.listThreads = async () => ({ data: [fresh], nextCursor: null })
  await store.retryThreadList()
  expect(store.threads).toEqual([fresh])
  expect(store.threadsError).toBeNull()
})

test('archive navigation keeps the list and thread under the same path', async () => {
  const listScopes: boolean[] = []
  const { store, router } = await openInbox(
    async () => ({ ...history(1, 0, null), archived: true }),
    '/workspaces/work/agents/codex/threads',
    { listThreads: async (_workspace, _cursor, archived = false) => {
      listScopes.push(archived)
      return { data: archived ? [thread] : [], nextCursor: null }
    } },
  )
  await store.setArchiveView(true)
  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/archived-threads')
  expect(showsChat(router.currentRoute.value)).toBe(false)
  expect(listScopes.at(-1)).toBe(true)

  await store.openThread(thread.id)
  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/archived-threads/thread')
  expect(showsChat(router.currentRoute.value)).toBe(true)
  expect(store.selectedThreadId).toBe(thread.id)

  await store.showThreadList()
  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/archived-threads')
  expect(showsChat(router.currentRoute.value)).toBe(false)
  expect(store.selectedThreadId).toBeNull()
  expect(store.showArchived).toBe(true)

  await store.openDraft()
  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/draft')
  expect(showsChat(router.currentRoute.value)).toBe(true)
  expect(store.selectedThreadId).toBeNull()
  expect(store.showArchived).toBe(false)
})

test('restoring the open thread returns to the archive list', async () => {
  let archived = true
  const { store, router } = await openInbox(
    async () => ({ ...history(1, 0, null), archived }),
    '/workspaces/work/agents/codex/archived-threads/thread',
    {
      changeThread: async (_workspace, threadId, action) => {
        archived = false
        return { type: 'threadPlacementChanged', threadId, action, revision: 1 }
      },
      listThreads: async () => ({ data: archived ? [thread] : [], nextCursor: null }),
    },
  )
  expect(store.showArchived).toBe(true)
  expect(store.selectedThreadId).toBe(thread.id)

  await store.changeThread(thread.id, 'unarchive')
  await Bun.sleep(0)

  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/archived-threads')
  expect(store.showArchived).toBe(true)
  expect(store.selectedThreadId).toBeNull()
  expect(store.threads).not.toContainEqual(thread)
})

test('a new thread finishing after the user returns to the list does not reopen the chat', async () => {
  const { store, router } = await openConnectedInbox(async () => history(1, 0, null), '/workspaces/work/agents/codex/draft')
  const sent = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const created = { ...thread, id: 'created' }
  api.sendMessage = () => sent.promise
  store.draft = 'new thread'
  const sending = store.sendMessage()
  expect(store.outgoingMessage?.sending).toBe(true)

  await store.showThreadList({ forgetThread: true })
  expect(store.outgoingMessage).toBeUndefined()
  api.listThreads = async () => ({ data: [created, thread], nextCursor: null })
  sent.resolve({ thread: created, turnId: '1', live: { revision: 0, approvals: [] } })
  await sending

  expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
  expect(store.selectedThreadId).toBeNull()
  expect(store.threads).toContainEqual(created)
})

test('a sent message stays visible when opening and revisiting its thread before stored input arrives', async () => {
  const created = { ...thread, id: 'created' }
  const started = { revision: 1, approvals: [], turn: turn(1, 'inProgress') }
  const sent = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const read = Promise.withResolvers<ThreadHistory>()
  const { store, stream } = await openConnectedInbox(() => read.promise, '/workspaces/work/agents/codex/draft')
  api.sendMessage = () => sent.promise
  store.draft = 'new thread'
  const sending = store.sendMessage()
  const local = store.outgoingMessage?.message
  expect(local?.text).toBe('new thread')
  expect(store.outgoingMessage?.sending).toBe(true)
  expect(store.sentMessageTexts).toEqual([])

  sent.resolve({ thread: created, turnId: started.turn.id, live: started })
  await sending
  expect(store.selectedThreadId).toBe(created.id)
  expect(store.loadingThreadHistory).toBe(false)
  expect(store.transcriptTurns).toEqual([started.turn])
  expect(store.live).toEqual(started)
  expect(store.outgoingMessage?.message).toBe(local)
  expect(store.outgoingMessage).toMatchObject({ turnId: '1', sending: false })
  expect(store.sentMessageTexts).toEqual(['new thread'])

  await store.openDraft()
  expect(store.outgoingMessage).toBeUndefined()
  expect(store.sentMessageTexts).toEqual([])
  await store.openThread(created.id)
  expect(store.outgoingMessage?.message).toBe(local)
  expect(store.transcriptTurns).toEqual([])

  const userMessage = { id: 'stored', role: 'user', text: 'new thread' } as const
  const storedTurn = { ...started.turn, messages: [userMessage] }
  const liveWithInput = { ...started, revision: 2, turn: storedTurn }
  stream.publish({ type: 'live', threadId: created.id, live: liveWithInput })
  await Promise.resolve()
  expect(store.transcriptTurns).toEqual([])
  expect(store.outgoingMessage?.message).toBe(local)
  expect(store.sentMessageTexts).toEqual(['new thread'])

  read.resolve({
    ...history(1, 0, null, liveWithInput), thread: created,
    turns: [storedTurn],
  })
  await Bun.sleep(0)
  expect(store.outgoingMessage).toBeUndefined()
  expect(store.transcriptTurns[0]?.messages).toEqual([userMessage])
  expect(store.sentMessageTexts).toEqual(['new thread'])
})

test('only live input for the same receipt replaces the sending bubble before confirmation', async () => {
  const sent = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null))
  let receipt: string | undefined
  api.sendMessage = (_workspace, _text, _id, _files, _options, id) => {
    receipt = id
    return sent.promise
  }
  store.draft = 'same text'
  const sending = store.sendMessage()
  const input = { id: 'input', role: 'user', text: 'same text' } as const
  const publish = (live: LiveThread) => stream.publish({ type: 'live', threadId: thread.id, live })

  publish({ revision: 1, approvals: [], turnReceiptId: 'other-receipt', turn: { ...turn(1), messages: [input] } })
  expect(store.outgoingMessage).toMatchObject({ sending: true, message: { text: input.text } })

  const own = {
    revision: 2, approvals: [], turnReceiptId: receipt,
    turn: { ...turn(2, 'inProgress'), messages: [{ ...input, id: 'own-input' }] },
  }
  publish(own)
  expect(store.outgoingMessage).toBeUndefined()
  sent.resolve({ thread, turnId: '2', live: own })
  await sending
  expect(store.outgoingMessage).toBeUndefined()
})

test.each([
  ['Codex history', 'codex', false],
  ['ACP replay', 'opencode', false],
  ['ACP reply absent from replay', 'opencode', true],
] as const)('%s takes over the acknowledged prompt when a revisited thread has history', async (_scenario, backend, unlinked) => {
  const selected = { ...thread, backend }
  const saved = { ...history(1, 0, null), thread: selected }
  const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const { store, stream } = await openConnectedInbox(async () => saved, `/workspaces/work/agents/${backend}/threads/${thread.id}`)
  let receipt: string | undefined
  api.sendMessage = (_scope, _text, _id, _files, _options, id) => {
    receipt = id
    return reply.promise
  }
  store.draft = 'Keep the prompt visible'
  const sending = store.sendMessage()
  const read = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => read.promise
  await store.openDraft()
  await store.openThread(thread.id)

  const input = { id: 'input', role: 'user' as const, text: 'Keep the prompt visible' }
  const active = { ...turn(1, 'inProgress'), messages: [input] }
  const live = { revision: 2, approvals: [], turnReceiptId: receipt, turn: active }
  if (!unlinked) stream.publish({ type: 'live', threadId: thread.id, live })
  expect(store.transcriptTurns).toEqual([])
  expect(store.outgoingMessage?.message.text).toBe(input.text)

  reply.resolve({ thread: selected, turnId: active.id, live })
  await sending
  expect(store.outgoingMessage).toMatchObject({ message: { text: input.text }, sending: false })
  expect(store.sentMessageTexts).toEqual([input.text])

  const completed = { ...active, status: 'completed' as const }
  const replacement = unlinked ? { ...completed, unlinkedPreview: true as const, messages: [input,
    { id: 'reply', role: 'assistant' as const, text: 'Reply available only in the live snapshot' },
  ] }
    : { ...completed, id: backend === 'codex' ? active.id : 'replayed' }
  read.resolve(unlinked ? { ...saved, live: { ...live, revision: 3, turn: replacement, turnIsTransient: true } }
    : { ...saved, turns: [replacement], live: { revision: 3, approvals: [], storedTurnId: active.id } })
  await Promise.resolve()
  expect(store.transcriptTurns).toEqual([replacement])
  expect(store.outgoingMessage).toBeUndefined()
  expect(store.sentMessageTexts).toEqual([input.text])
})

test('a created thread is selected only after the router accepts its URL', async () => {
  const created = { ...thread, id: 'created' }
  const started = { revision: 1, approvals: [], turn: turn(1, 'inProgress') }
  const historyRequest = Promise.withResolvers<ThreadHistory>()
  const requestedIds: string[] = []
  const { store, router } = await openConnectedInbox((_workspace, id) => {
    requestedIds.push(id)
    return historyRequest.promise
  }, '/workspaces/work/agents/codex/draft')
  api.sendMessage = async () => ({ thread: created, turnId: started.turn.id, live: started })
  api.listThreads = async () => ({ data: [created, thread], nextCursor: null })
  const removeGuard = router.beforeEach((to) => to.params.threadId !== created.id)

  store.draft = 'new thread'
  await store.sendMessage()
  removeGuard()
  expect(router.currentRoute.value.name).toBe('draft')
  expect(store.selectedThreadId).toBeNull()
  expect(store.threads).toContainEqual(created)
  expect(requestedIds).toEqual([])

  const accepted = { ...thread, id: 'accepted' }
  api.sendMessage = async () => ({ thread: accepted, turnId: started.turn.id, live: started })
  api.listThreads = async () => ({ data: [accepted, created, thread], nextCursor: null })
  store.draft = 'start another thread'
  await store.sendMessage()
  expect(router.currentRoute.value.fullPath).toBe(`/workspaces/${workspace.id}/agents/codex/threads/${accepted.id}`)
  expect(store.selectedThreadId).toBe(accepted.id)
  expect(store.live).toEqual(started)
  expect(requestedIds).toEqual([accepted.id])
  historyRequest.resolve({ ...history(1, 0, null, started), thread: accepted })
})

test('HTTP renders the workspace while SSE waits for its first response', async () => {
  const { store, stream } = await openInbox(async () => history(1, 1, null))
  expect(store.connection).toBe('connecting')
  expect(store.threadsPhase).toBe('ready')
  expect(store.threadHistoryPhase).toBe('ready')
  stream.onerror()
  expect(store.connection).toBe('offline')
  expect(store.threadHistoryPhase).toBe('ready')
})

test('an early live event updates controls while the transcript waits for its first history page', async () => {
  const read = Promise.withResolvers<ThreadHistory>()
  const { store, stream } = await openConnectedInbox(() => read.promise)
  const current = { ...turn(31, 'inProgress'), messages: [{ id: 'prompt', role: 'user' as const, text: 'Latest prompt' }] }
  stream.publish({ type: 'live', threadId: thread.id, live: { revision: 2, approvals: [], turn: current } })

  expect(store.allTurns).toEqual([current])
  expect(store.canStop).toBe(true)
  expect(store.transcriptTurns).toEqual([])

  read.resolve(history(1, 30, 'older', { revision: 1, approvals: [] }))
  await Bun.sleep(0)

  expect(store.transcriptTurns).toEqual([...history(1, 30, 'older').turns.toReversed(), current])
  expect(store.turnCursor).toBe('older')
})

test('an offline composer keeps the draft and resumes sending when the stream reconnects', async () => {
  jest.useFakeTimers()
  try {
    let sends = 0
    const { store, stream, streams } = await openInbox(async () => history(1, 0, null), undefined, {
      sendMessage: async () => {
        sends++
        return { thread, turnId: '1', live: { approvals: [], revision: 0 } }
      },
    })
    const file = new File(['attached text'], 'notes.txt')
    store.draft = 'Keep this draft'
    store.attachFiles([file])
    expect(store.canSend).toBe(false)
    await store.sendMessage()
    expect(sends).toBe(0)
    stream.onopen()
    await Promise.resolve()
    expect(store.canSend).toBe(true)

    stream.onerror()
    expect(store.canSend).toBe(false)
    await store.sendMessage()
    expect(sends).toBe(0)
    expect(store.draft).toBe('Keep this draft')
    expect(store.draftFiles).toEqual([file])

    const latest = Promise.withResolvers<ThreadHistory>()
    api.getThreadHistory = () => latest.promise
    jest.advanceTimersByTime(3_000)
    streams[1]!.onopen()
    expect(store.canSend).toBe(false)
    await store.sendMessage()
    expect(sends).toBe(0)
    const running = turn(1, 'inProgress')
    latest.resolve(history(1, 0, null, { revision: 1, approvals: [], turn: running }))
    await Promise.resolve()
    expect(store.active).toBe(true)
    expect(store.canSend).toBe(false)
    streams[1]!.publish({ type: 'live', threadId: thread.id, live: { revision: 2, approvals: [], turn: turn(1) } })
    expect(store.canSend).toBe(true)
    expect(store.draft).toBe('Keep this draft')
    expect(store.draftFiles).toEqual([file])
    await store.sendMessage()
    expect(sends).toBe(1)
  } finally {
    jest.useRealTimers()
  }
})

test('a failed thread sync keeps history readable and sending paused until retry succeeds', async () => {
  const { store, stream } = await openConnectedInbox(async () => history(1, 1, null))
  store.draft = 'Follow-up'
  api.getThreadHistory = async () => { throw new Error('sync unavailable') }
  stream.onopen()
  await Promise.resolve()
  expect(store.connection).toBe('online')
  expect(store.threadSync).toBe('initial')
  expect(store.threadHistoryError?.message).toBe('sync unavailable')
  expect(store.turns.map(({ id }) => id)).toEqual(['1'])
  expect(store.canSend).toBe(false)

  api.getThreadHistory = async () => history(1, 1, null)
  await store.refreshThreadHistory()
  expect(store.threadSync).toBeUndefined()
  expect(store.threadHistoryError).toBeNull()
  expect(store.canSend).toBe(true)
})

test('opening the stream replaces outstanding initial HTTP reads', async () => {
  let reads = 0
  let listings = 0
  let initialHistorySignal: AbortSignal | undefined
  let initialListSignal: AbortSignal | undefined
  const initialHistory = Promise.withResolvers<ThreadHistory>()
  const initialList = Promise.withResolvers<Awaited<ReturnType<typeof api.listThreads>>>()
  const { store, stream } = await openInbox(async (_workspace, _id, _cursor, signal) => {
    reads++
    if (reads === 1) {
      initialHistorySignal = signal
      return initialHistory.promise
    }
    return history(1, 1, null, { revision: 2, approvals: [], turn: turn(1) })
  }, undefined, {
    listThreads: async (_workspace, _cursor, _archived, signal) => {
      listings++
      if (listings === 1) {
        initialListSignal = signal
        return initialList.promise
      }
      return { data: [thread], nextCursor: null }
    },
  })
  expect(reads).toBe(1)
  expect(listings).toBe(1)
  stream.onopen()
  await Bun.sleep(0)
  expect(initialHistorySignal?.aborted).toBe(true)
  expect(initialListSignal?.aborted).toBe(true)
  expect(reads).toBe(2)
  expect(listings).toBe(2)
  expect(store.turns.map(({ id }) => id)).toEqual(['1'])
  expect(store.threads).toEqual([thread])
  initialHistory.resolve(history(1, 0, null, { revision: 10, approvals: [], turn: turn(2, 'inProgress') }))
  initialList.resolve({ data: [], nextCursor: null })
  await Bun.sleep(0)
  expect(store.active).toBe(false)
  expect(store.threads).toEqual([thread])
})

test('the first stream connection can follow a server restart', async () => {
  const { store, stream } = await openInbox(async () =>
    history(1, 0, null, { revision: 10, approvals: [], turn: turn(1, 'inProgress') }),
  )
  expect(store.active).toBe(true)
  api.getThreadHistory = async () => history(1, 1, null, { revision: 1, approvals: [], turn: turn(1) })
  stream.onopen()
  await Bun.sleep(0)
  expect(store.active).toBe(false)
  expect(store.live.revision).toBe(1)
})

test('reconnecting refreshes the list while an older read is still pending', async () => {
  jest.useFakeTimers()
  try {
    const { store, stream, streams } = await openInbox(async () => history(1, 0, null))
    stream.onopen()
    await store.refreshThreadList()
    const oldList = Promise.withResolvers<Awaited<ReturnType<typeof api.listThreads>>>()
    const fresh = { ...thread, name: 'After reconnect' }
    let signal: AbortSignal | undefined
    api.listThreads = async (_workspace, _cursor, _archived, requestSignal) => {
      if (signal) return { data: [fresh], nextCursor: null }
      signal = requestSignal
      return oldList.promise
    }
    const pending = store.refreshThreadList()
    stream.onerror()
    jest.advanceTimersByTime(3_000)
    streams[1]!.onopen()
    await store.refreshThreadList()
    expect(signal?.aborted).toBe(true)
    expect(store.threads).toEqual([fresh])
    oldList.resolve({ data: [], nextCursor: null })
    await pending
    expect(store.threads).toEqual([fresh])
  } finally {
    jest.useRealTimers()
  }
})

test('manual reconnect restores sending after the automatic retry is exhausted', async () => {
  jest.useFakeTimers()
  try {
    const { store, streams } = await openInbox(async () => history(1, 0, null))
    const file = new File(['attached text'], 'notes.txt')
    store.draft = 'Keep this draft'
    store.attachFiles([file])
    jest.advanceTimersByTime(5_000)
    expect(streams).toHaveLength(1)
    expect(streams[0]!.readyState).toBe(streams[0]!.CLOSED)
    expect(store.connection).toBe('offline')
    expect(store.threadHistoryPhase).toBe('ready')

    jest.advanceTimersByTime(3_000)
    expect(streams).toHaveLength(2)
    expect(store.connection).toBe('reconnecting')
    streams[1]!.onopen()
    streams[1]!.onerror()
    jest.advanceTimersByTime(60_000)
    expect(streams).toHaveLength(2)
    expect(store.connection).toBe('offline')

    const latest = Promise.withResolvers<ThreadHistory>()
    api.getThreadHistory = () => latest.promise
    store.reconnectEvents()
    expect(store.connection).toBe('reconnecting')
    streams[2]!.onopen()
    expect(store.threadSync).toBe('recovery')
    expect(store.canSend).toBe(false)
    latest.resolve(history(1, 0, null))
    await Promise.resolve()
    expect(store.canSend).toBe(true)
    expect(store.threadSync).toBeUndefined()
    expect(store.selectedThreadId).toBe(thread.id)
    expect(store.draft).toBe('Keep this draft')
    expect(store.draftFiles).toEqual([file])
  } finally {
    jest.useRealTimers()
  }
})

test('manual reconnect replaces the queued retry and allows only one attempt in flight', async () => {
  jest.useFakeTimers()
  try {
    const { store, stream, streams } = await openConnectedInbox(async () => history(1, 0, null))
    stream.onerror()
    store.reconnectEvents()
    store.reconnectEvents()
    stream.onopen()
    jest.advanceTimersByTime(3_000)
    expect(streams).toHaveLength(2)
    expect(store.connection).toBe('reconnecting')

    jest.advanceTimersByTime(2_000)
    expect(store.connection).toBe('offline')
    jest.advanceTimersByTime(3_000)
    expect(streams).toHaveLength(2)
    store.reconnectEvents()
    expect(streams).toHaveLength(3)
    store.stop()
    expect(streams[2]!.readyState).toBe(streams[2]!.CLOSED)
    streams[2]!.onopen()
    jest.advanceTimersByTime(8_000)
    expect(streams).toHaveLength(3)
    expect(store.connection).toBe('connecting')
  } finally {
    jest.useRealTimers()
  }
})

test('heartbeats keep the stream open and silence triggers a resync', async () => {
  jest.useFakeTimers()
  try {
    let snapshot: LiveThread = { revision: 1, approvals: [], turn: turn(1, 'inProgress') }
    const { store, stream, streams } = await openConnectedInbox(async () => history(1, 0, null, snapshot))
    expect(store.active).toBe(true)
    jest.advanceTimersByTime(30_000)
    stream.dispatchEvent(new Event('heartbeat'))
    jest.advanceTimersByTime(30_000)
    expect(store.connection).toBe('online')
    jest.advanceTimersByTime(15_000)
    expect(stream.readyState).toBe(stream.CLOSED)
    expect(store.connection).toBe('offline')
    jest.advanceTimersByTime(3_000)
    expect(streams).toHaveLength(2)
    snapshot = { revision: 2, approvals: [], turn: turn(1) }
    streams[1]!.onopen()
    await Promise.resolve()
    expect(store.active).toBe(false)
  } finally {
    inbox?.stop()
    jest.useRealTimers()
  }
})

test('manual reconnect leaves an online stream open', async () => {
  const { store, stream, streams } = await openConnectedInbox(async () => history(1, 0, null))
  store.reconnectEvents()
  expect(stream.readyState).not.toBe(stream.CLOSED)
  expect(store.connection).toBe('online')
  expect(streams).toHaveLength(1)
})

test('a slow workspace check survives stream replacement and cancels retries for a removed workspace', async () => {
  jest.useFakeTimers()
  try {
    const { store, stream, streams, router } = await openInbox(async () => history(1, 0, null))
    const catalog = Promise.withResolvers<Awaited<ReturnType<typeof api.workspaces>>>()
    let checks = 0
    api.workspaces = () => {
      checks++
      return catalog.promise
    }
    stream.close()
    stream.onerror()
    jest.advanceTimersByTime(3_000)
    const replacement = streams[1]!
    replacement.close()
    replacement.onerror()
    expect(checks).toBe(1)

    const other = { id: 'other', path: '/other' }
    const navigated = Promise.withResolvers<void>()
    const removeHook = router.afterEach((to) => {
      if (to.params.workspaceId === other.id) navigated.resolve()
    })
    catalog.resolve({ workspaces: [other], defaultId: other.id })
    await navigated.promise
    removeHook()
    expect(store.activeWorkspaceId).toBe(other.id)
    expect(streams).toHaveLength(3)
    jest.advanceTimersByTime(3_000)
    expect(streams).toHaveLength(3)
  } finally {
    jest.useRealTimers()
  }
})

test('a rename updates the list and open thread without refetching or losing to an older read', async () => {
  const late = Promise.withResolvers<ThreadHistory>()
  let listings = 0
  const { store, stream } = await openInbox(() => late.promise, undefined, {
    listThreads: async () => {
      listings++
      return { data: [thread], nextCursor: null }
    },
  })
  stream.publish({ type: 'threadRenamed', threadId: thread.id, name: 'New title', revision: 1 })
  expect(store.threads[0]?.name).toBe('New title')
  late.resolve(history(1, 0, null))
  await Bun.sleep(0)
  expect(store.threadTitle).toBe('New title')
  expect(listings).toBe(1)
})

test('a late rename confirmation cannot replace a newer title or mask a fresh HTTP read', async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<typeof api.renameThread>>>()
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null), undefined, {
    renameThread: () => response.promise,
  })
  const pending = store.renameThread('First title')
  const rename = { type: 'threadRenamed', threadId: thread.id, name: 'First title', revision: 1 } as const
  stream.publish({ ...rename, name: 'Second title', revision: 2 })
  response.resolve(rename)
  await pending
  expect(store.threadTitle).toBe('Second title')
  expect(store.threads[0]?.name).toBe('Second title')

  const fresh = { ...thread, name: 'Third title' }
  api.getThreadHistory = async () => ({ ...history(1, 0, null), thread: fresh })
  api.listThreads = async () => ({ data: [fresh], nextCursor: null })
  await Promise.all([store.refreshThreadHistory(), store.refreshThreadList()])
  expect(store.threadTitle).toBe('Third title')
  expect(store.threads[0]?.name).toBe('Third title')
})

test('an offline rename revalidates through HTTP after a server restart', async () => {
  const { store, stream } = await openInbox(async () => history(1, 0, null))
  stream.onopen()
  await Bun.sleep(0)
  stream.publish({ type: 'threadRenamed', threadId: thread.id, name: 'Old server title', revision: 10 })
  stream.onerror()

  const renamed = { ...thread, name: 'New server title' }
  api.renameThread = async () => ({ type: 'threadRenamed', threadId: thread.id, name: renamed.name, revision: 1 })
  api.getThreadHistory = async () => ({ ...history(1, 0, null), thread: renamed })
  api.listThreads = async () => ({ data: [renamed], nextCursor: null })
  expect(await store.renameThread(renamed.name)).toBe(true)
  await Bun.sleep(0)
  expect(store.threadTitle).toBe(renamed.name)
  expect(store.threads).toEqual([renamed])
})

test('list invalidation refreshes changes inside later pages with an unchanged first page', async () => {
  const older = { ...thread, id: 'older', updatedAt: 1 }
  const oldest = { ...thread, id: 'oldest' }
  let tail = [older, oldest]
  const cursors: (string | undefined)[] = []
  const { store, stream } = await openInbox(async () => history(1, 0, null), undefined, {
    listThreads: async (_workspace, cursor) => {
      cursors.push(cursor)
      return cursor ? { data: tail, nextCursor: null } : { data: [thread], nextCursor: 'earlier' }
    },
  })
  await store.loadMoreThreads()
  stream.publish({ type: 'live', threadId: thread.id, live: { revision: 1, approvals: [], turn: turn(1) } })
  expect(cursors).toEqual([undefined, 'earlier'])
  tail = [{ ...oldest, updatedAt: 2 }, older]
  stream.publish({ type: 'threadListInvalidated' })
  await Bun.sleep(0)
  expect(cursors).toEqual([undefined, 'earlier', undefined, 'earlier'])
  expect(store.threads).toEqual([thread, ...tail])
})

test('a delayed archive response cannot undo a newer restore event', async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<typeof api.changeThread>>>()
  let archived = false
  const { store, stream } = await openInbox(async () => history(1, 0, null), '/workspaces/work/agents/codex/threads', {
    changeThread: () => response.promise,
    listThreads: async () => ({ data: archived ? [] : [thread], nextCursor: null }),
  })
  const request = store.changeThread(thread.id, 'archive')
  const archive = { type: 'threadPlacementChanged', threadId: thread.id, action: 'archive', revision: 1 } as const
  archived = true
  stream.publish(archive)
  expect(store.threads).toEqual([])
  archived = false
  stream.publish({ ...archive, action: 'unarchive', revision: 2 })
  await Bun.sleep(0)
  expect(store.threads).toEqual([thread])
  response.resolve(archive)
  await request
  expect(store.threads).toEqual([thread])
  await store.refreshThreadList()
  expect(store.threads).toEqual([thread])
})

test('an older history response cannot overwrite a newer stream snapshot', async () => {
  const late = Promise.withResolvers<ThreadHistory>()
  const { store, stream } = await openInbox(() => late.promise)
  stream.publish({ type: 'live', threadId: thread.id, live: { revision: 9, approvals: [], turn: turn(1) } })
  late.resolve(history(1, 1, null, { revision: 8, approvals: [], turn: turn(1, 'inProgress') }))
  await Bun.sleep(0)
  expect(store.live.revision).toBe(9)
  expect(store.active).toBe(false)
})

test.each([undefined, turn(1, 'inProgress')])('an evicted completion reloads the stored turn (older live turn: %p)', async (olderTurn) => {
  const reloaded = Promise.withResolvers<ThreadHistory>()
  const { store, stream } = await openInbox(async () =>
    history(1, 0, null, { revision: 1, approvals: [], turn: turn(1, 'inProgress') }),
  )
  expect(store.active).toBe(true)
  api.getThreadHistory = () => reloaded.promise
  stream.publish({ type: 'live', threadId: thread.id, live: { revision: 2, approvals: [] } })
  expect(store.live.revision).toBe(2)
  expect(store.live.turn).toBeUndefined()
  expect(store.active).toBe(false)
  expect(store.allTurns).toEqual([turn(1, 'recorded')])
  expect(store.loadingThreadHistory).toBe(false)
  reloaded.resolve(history(1, 1, null, { revision: 1, approvals: [], turn: olderTurn }))
  await Bun.sleep(0)
  expect(store.active).toBe(false)
  expect(store.live.revision).toBe(2)
  expect(store.allTurns.map(({ id, status }) => ({ id, status }))).toEqual([{ id: '1', status: 'completed' }])
})

test('reconnect preserves the visible reply while accepting a restarted server revision', async () => {
  const reply = { id: 'reply', role: 'assistant', text: 'Still visible' } as const
  const started = { ...turn(1, 'inProgress'), messages: [reply] }
  const { store, stream } = await openInbox(async () => history(1, 0, null, { revision: 9, approvals: [], turn: started }))
  stream.onopen()
  await Bun.sleep(0)
  const reloaded = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => reloaded.promise
  stream.onopen()
  expect(store.transcriptTurns[0]?.messages).toEqual([reply])
  expect(store.loadingThreadHistory).toBe(false)
  const completed = { ...started, status: 'completed' } as const
  reloaded.resolve({ ...history(1, 0, null, { revision: 1, approvals: [], turn: completed }), turns: [completed] })
  await Bun.sleep(0)
  expect(store.live.revision).toBe(1)
  expect(store.active).toBe(false)
  expect(store.allTurns[0]?.messages).toEqual([reply])
})

test('only the new reply is running when provider history still marks the pre-restart reply in progress', async () => {
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null))
  const partial = { id: 'partial', role: 'assistant', text: 'Reply before restart' } as const
  const previous = { ...turn(1, 'inProgress'), messages: [partial] }
  api.sendMessage = async () => ({ thread, turnId: previous.id, live: { revision: 10, approvals: [], turn: previous } })
  store.draft = 'First message'
  await store.sendMessage()
  expect(store.allTurns).toEqual([previous])

  api.getThreadHistory = async () => ({ ...history(1, 0, null), turns: [previous] })
  stream.onopen()
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([{ ...previous, status: 'recorded' }])

  const next = turn(2, 'inProgress')
  api.sendMessage = async () => ({ thread, turnId: next.id, live: { revision: 1, approvals: [], turn: next } })
  store.draft = 'Second message'
  expect(store.canSend).toBe(true)
  await store.sendMessage()
  expect(store.allTurns).toEqual([{ ...previous, status: 'recorded' }, next])
  expect(store.active).toBe(true)
})

test('a send response from before reconnect cannot overwrite the new stream', async () => {
  const { store, stream } = await openInbox(async () => history(1, 0, null))
  stream.onopen()
  await Bun.sleep(0)
  const sent = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  api.sendMessage = () => sent.promise
  store.draft = 'submitted before reconnect'
  const sending = store.sendMessage()

  const completed = { revision: 1, approvals: [], turn: turn(1) }
  api.getThreadHistory = async () => history(1, 1, null, completed)
  stream.onopen()
  await Bun.sleep(0)
  expect(store.live.revision).toBe(1)
  expect(store.live.storedTurnId).toBe('1')
  expect(store.live.turn).toBeUndefined()
  sent.resolve({ thread, turnId: '1', live: { revision: 30, approvals: [], turn: turn(1, 'inProgress') } })
  await sending
  expect(store.live.revision).toBe(1)
  expect(store.live.storedTurnId).toBe('1')
  expect(store.live.turn).toBeUndefined()
  expect(store.active).toBe(false)
})

test.each([false, true])('reconnect retains the current unlinked ACP reply (send response first: %s)', async (sendFirst) => {
  const acpThread = { ...thread, backend: 'opencode' as const }
  const { store, stream, streams } = await openConnectedInbox(
    async () => ({ ...history(1, 0, null), thread: acpThread }),
    '/workspaces/work/agents/opencode/threads/thread',
  )
  const sent = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const recover = Promise.withResolvers<ThreadHistory>()
  const request = jest.fn<typeof api.sendMessage>(() => sent.promise)
  api.sendMessage = request
  store.draft = 'Prompt'
  const sending = store.sendMessage()
  const receipt = request.mock.calls[0]?.[5]
  expect(receipt).toBeDefined()

  const completed = { ...turn(1), unlinkedPreview: true as const, messages: [
    { id: 'reply', role: 'assistant' as const, text: 'Completed while reconnecting' },
  ] }
  const recovered = { revision: 2, approvals: [], turn: completed, turnIsTransient: true as const, turnReceiptId: receipt }
  const oldResponse = { thread: acpThread, turnId: completed.id, live: {
    ...recovered, revision: 1, turn: turn(1, 'inProgress'),
  } }
  api.getThreadHistory = () => recover.promise
  stream.onerror()
  store.reconnectEvents()
  streams[1]!.onopen()
  if (sendFirst) {
    sent.resolve(oldResponse)
    await sending
  }
  recover.resolve({ ...history(1, 0, null, recovered), thread: acpThread })
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([completed])

  if (!sendFirst) {
    sent.resolve(oldResponse)
    await sending
  }
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([completed])
  expect(store.active).toBe(false)
})

test('provider history takes over the finished reply even if a partial live snapshot arrives late', async () => {
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null))
  const prefix = { id: 'output', role: 'assistant', text: 'Prefix' } as const
  const saved = { ...turn(1), messages: [{ ...prefix, text: 'Prefix and final answer' }] }
  const provisional = { approvals: [], revision: 2, turn: { ...turn(1), messages: [prefix] } }
  const reading = Promise.withResolvers<ThreadHistory>()
  const getThreadHistory = jest.fn(() => reading.promise)
  api.getThreadHistory = getThreadHistory
  stream.publish({ type: 'live', threadId: thread.id, live: provisional })
  expect(store.allTurns[0]?.messages).toEqual([prefix])
  expect(getThreadHistory).toHaveBeenCalledTimes(1)
  reading.resolve({ ...history(1, 0, null, provisional), turns: [saved] })
  await Bun.sleep(0)
  expect(store.live).toMatchObject({ storedTurnId: saved.id })
  expect(store.live.turn).toBeUndefined()
  expect(store.allTurns).toEqual([saved])

  stream.publish({ type: 'live', threadId: thread.id, live: provisional })
  stream.publish({ type: 'live', threadId: thread.id, live: { approvals: [], revision: 3, turn: turn(2, 'inProgress') } })
  expect(store.allTurns).toEqual([saved, turn(2, 'inProgress')])
  expect(getThreadHistory).toHaveBeenCalledTimes(1)
})

test('only the latest completed Codex reply stays visible while history catches up', async () => {
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null))
  const reading = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => reading.promise
  const reply = { id: 'reply', role: 'assistant', text: 'Live answer' } as const
  const first = { ...turn(1), messages: [reply] }
  const second = { ...turn(2), messages: [{ ...reply, text: 'Second live answer' }] }
  const running = turn(3, 'inProgress')
  const publish = (revision: number, turn: Turn) =>
    stream.publish({ type: 'live', threadId: thread.id, live: { revision, approvals: [], turn } })

  publish(1, first)
  publish(2, turn(2, 'inProgress'))
  expect(store.allTurns).toEqual([first, turn(2, 'inProgress')])
  publish(3, second)
  publish(4, running)
  expect(store.allTurns).toEqual([second, running])
  const live = { revision: 4, approvals: [], turn: running }
  reading.resolve({ ...history(1, 0, null, live), turns: [turn(2, 'inProgress'), turn(1, 'inProgress')] })
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([turn(1, 'recorded'), second, running])

  const stored = { ...second, messages: [{ ...reply, text: 'Stored second answer' }] }
  api.getThreadHistory = async () => ({ ...history(1, 0, null, live), turns: [stored, first] })
  await store.refreshThreadHistory()
  expect(store.allTurns).toEqual([first, stored, running])
})

test('an unmatched Codex preview is omitted from a disjoint newer history page', async () => {
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null))
  const reading = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => reading.promise
  const publish = (revision: number, current: Turn) =>
    stream.publish({ type: 'live', threadId: thread.id, live: { revision, approvals: [], turn: current } })
  const first = turn(1)
  publish(1, first)
  publish(2, turn(2, 'inProgress'))
  expect(store.allTurns).toEqual([first, turn(2, 'inProgress')])

  const latest = turn(14, 'inProgress')
  publish(3, latest)
  const page = history(4, 13, 'earlier', { revision: 3, approvals: [], turn: latest })
  reading.resolve(page)
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([...page.turns.toReversed(), latest])
})

test('an older Codex history page keeps the preview before its known live successor', async () => {
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null))
  const reading = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => reading.promise
  const previous = turn(11)
  const next = turn(12, 'inProgress')
  const live = { revision: 2, approvals: [], turn: next }
  stream.publish({ type: 'live', threadId: thread.id, live: { ...live, revision: 1, turn: previous } })
  stream.publish({ type: 'live', threadId: thread.id, live })
  expect(store.allTurns).toEqual([previous, next])

  const earlier = history(1, 10, null, live)
  reading.resolve(earlier)
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([...earlier.turns.toReversed(), previous, next])
})

test('an ACP reply stays visible after the next turn ends until replay supplies its answer', async () => {
  const acpThread = { ...thread, backend: 'opencode' as const }
  const input = { id: 'input', role: 'user', text: 'Prompt' } as const
  const answer = { id: 'answer', role: 'assistant', text: 'Streamed answer' } as const
  const previous = { ...turn(1), messages: [input, answer] }
  const firstLive = { revision: 1, approvals: [], turn: previous, turnIsTransient: true as const }
  const { store, stream } = await openConnectedInbox(
    async () => ({ ...history(1, 0, null, firstLive), thread: acpThread }),
    '/workspaces/work/agents/opencode/threads/thread',
  )
  expect(store.allTurns).toEqual([previous])

  const next = turn(2, 'inProgress')
  const live = { ...firstLive, revision: 2, turn: next }
  const promptOnly = { ...turn(3, 'recorded'), messages: [input] }
  api.getThreadHistory = async () => ({ ...history(1, 0, null, live), thread: acpThread, turns: [promptOnly],
    replays: [{ turnId: previous.id, rowId: promptOnly.id, complete: false }],
  })
  stream.publish({ type: 'live', threadId: thread.id, live })
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([previous, next])

  const completed = { ...next, status: 'completed' as const }
  const completedLive = { ...live, revision: 3, turn: completed }
  const shortened = { ...promptOnly, messages: [input, { ...answer, text: 'Streamed' }] }
  const storedSuccessor = turn(6, 'recorded')
  const storedLive = { revision: 3, approvals: [], storedTurnId: completed.id }
  api.getThreadHistory = async () => ({ ...history(1, 0, null, storedLive), thread: acpThread, turns: [storedSuccessor, shortened],
    replays: [
      { turnId: previous.id, rowId: shortened.id, complete: true },
      { turnId: completed.id, rowId: storedSuccessor.id, complete: true },
    ],
  })
  stream.publish({ type: 'live', threadId: thread.id, live: completedLive })
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([previous, storedSuccessor])

  const stored = { ...promptOnly, messages: [input, { ...answer, text: 'Stored answer' }] }
  api.getThreadHistory = async () => ({ ...history(1, 0, null, storedLive), thread: acpThread, turns: [storedSuccessor, stored],
    replays: [
      { turnId: previous.id, rowId: stored.id, complete: true },
      { turnId: completed.id, rowId: storedSuccessor.id, complete: true },
    ],
  })
  await store.refreshThreadHistory()
  expect(store.allTurns).toEqual([stored, storedSuccessor])
})

test('an unlinked ACP reply is only a live preview and leaves the agent history intact', async () => {
  const acpThread = { ...thread, backend: 'opencode' as const }
  const stored = { ...turn(1, 'recorded'), messages: [{ id: 'saved', role: 'assistant' as const, text: 'Agent history' }] }
  const preview = { ...turn(2), unlinkedPreview: true as const, messages: [
    { id: 'live', role: 'assistant' as const, text: 'Latest live reply' },
  ] }
  const live = { revision: 1, approvals: [], turn: preview, turnIsTransient: true as const }
  const { store, stream } = await openConnectedInbox(
    async () => ({ ...history(1, 0, null, live), thread: acpThread, turns: [stored] }),
    '/workspaces/work/agents/opencode/threads/thread',
  )
  expect(store.allTurns).toEqual([stored])

  stream.publish({ type: 'live', threadId: thread.id, live })
  expect(store.allTurns).toEqual([stored, preview])

  const next = turn(3, 'inProgress')
  const nextLive = { ...live, revision: 2, turn: next }
  api.getThreadHistory = async () => ({ ...history(1, 0, null, nextLive), thread: acpThread, turns: [stored] })
  stream.publish({ type: 'live', threadId: thread.id, live: nextLive })
  await Bun.sleep(0)
  expect(store.allTurns).toEqual([stored, next])
})

test('sending applies remote downgrades and requires a local selection for full access', async () => {
  const stored = new Map<string, string>()
  let blockWrites = false
  const browser = new EventTarget()
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const restoreStorage = mockStorage(stored, () => blockWrites)
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser })
  try {
    const { store } = await openConnectedInbox(async () => history(1, 0, null))
    const key = storageKeys.approvalMode(workspace.id)
    const requests: unknown[] = []
    api.sendMessage = async (_workspace, _text, _id, _files, options) => {
      requests.push(options)
      return { thread, turnId: '1', live: { revision: 0, approvals: [] } }
    }
    store.draft = 'sandboxed draft'
    stored.set(key, 'full-access')
    await store.sendMessage()
    expect(store.approvalMode).toBe('on-request')
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'on-request' })

    store.setApprovalMode('full-access')
    store.draft = 'explicit full access'
    await store.sendMessage()
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access' })

    // Storage can already contain the second write when the first event is delivered.
    for (const newValue of [null, 'full-access']) {
      browser.dispatchEvent(Object.assign(new Event('storage'), { storageArea: localStorage, key, newValue }))
    }
    expect(store.approvalMode).toBe('on-request')
    store.draft = 'after rapid remote changes'
    await store.sendMessage()
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'on-request' })

    store.setApprovalMode('full-access')
    store.draft = 'downgraded remotely'
    stored.delete(key)
    await store.sendMessage()
    expect(store.approvalMode).toBe('on-request')
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'on-request' })

    blockWrites = true
    store.setApprovalMode('never')
    expect(store.error).toMatchObject({ code: 'approvalModeNotSaved' })
    store.draft = 'local mode only'
    await store.sendMessage()
    expect(store.approvalMode).toBe('never')
    expect(requests.at(-1)).toEqual({ approvalPolicy: 'never' })
  } finally {
    inbox?.stop()
    inbox = undefined
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    restoreStorage()
  }
})

test('editing an unconfirmed message preserves the draft and checks the original receipt', async () => {
  const { store } = await openConnectedInbox(async () => history(1, 0, null))
  const receipts: string[] = []
  const lookups: string[] = []
  api.sendMessage = async (_workspace, text, _id, _files, _options, receipt) => {
    expect(text).toBe('sample')
    if (!receipt) throw new Error('Missing receipt')
    receipts.push(receipt)
    throw new AppError('messageDeliveryUnknown')
  }
  api.messageReceipt = async (_workspace, receipt) => {
    lookups.push(receipt)
    if (lookups.length === 1) throw new AppError('messageDeliveryUnknown')
    return { thread, turnId: '1', live: { revision: 0, approvals: [] } }
  }
  store.draft = 'sample'
  await store.sendMessage()
  expect(store.draft).toBe('sample')
  store.draft = 'edited'
  await store.sendMessage()
  expect(store.canSend).toBe(false)
  expect(store.canCheckDelivery).toBe(true)
  await store.checkDelivery()
  expect(store.deliveryPhase).toBe('unconfirmed')
  await store.checkDelivery()
  expect(receipts).toHaveLength(1)
  expect(receipts[0]).toMatch(/^[0-9a-f]{32}$/)
  expect(lookups).toEqual([receipts[0], receipts[0]])
  expect(store.draft).toBe('edited')
  expect(store.canSend).toBe(true)
})

test('an expired send unlocks the composer even when the live turn finished first', async () => {
  const timeout = new AbortController()
  const deadline = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
  const pendingFetch = Object.assign((...[_url, init]: Parameters<typeof fetch>) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
  }), { preconnect: fetch.preconnect })
  const fetchMessage = jest.spyOn(globalThis, 'fetch').mockImplementation(pendingFetch)
  try {
    const { store, stream } = await openConnectedInbox(async () => history(1, 0, null))
    store.draft = 'sample'
    const sending = store.sendMessage()
    expect(fetchMessage.mock.calls[0]?.[1]?.signal).toBe(timeout.signal)
    stream.publish({ type: 'live', threadId: thread.id, live: { revision: 1, approvals: [], turn: turn(1) } })
    expect(store.draftSending).toBe(true)
    timeout.abort()
    await sending
    expect(store.draftSending).toBe(false)
    expect(store.canCheckDelivery).toBe(true)
    expect(store.deliveryPhase).toBe('unconfirmed')
  } finally {
    fetchMessage.mockRestore()
    deadline.mockRestore()
  }
})

test.each([
  ['messageReceiptMissing', 'missing', true],
  ['messageReceiptUnverifiable', 'unverifiable', false],
] as const)('resending after %s requires an explicit action', async (code, phase, reuseReceipt) => {
  const send = jest.fn<typeof api.sendMessage>()
    .mockRejectedValueOnce(new AppError('messageDeliveryUnknown'))
    .mockResolvedValueOnce({ thread, turnId: '1', live: { approvals: [], revision: 0 } })
  const messageReceipt = jest.fn(async () => { throw new AppError(code) })
  const { store } = await openConnectedInbox(async () => history(1, 0, null), undefined, { sendMessage: send, messageReceipt })

  store.draft = 'original'
  await store.sendMessage()
  store.draft = 'edited'
  await store.checkDelivery()
  expect(store.deliveryPhase).toBe(phase)
  expect(store.canResend).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  const originalReceiptId = send.mock.calls[0]?.[5]
  expect(messageReceipt).toHaveBeenCalledWith({ workspaceId: workspace.id, backend: 'codex' }, originalReceiptId)
  await store.sendOriginalAgain()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]?.[1]).toBe('original')
  expect(send.mock.calls[1]?.[5] === originalReceiptId).toBe(reuseReceipt)
  expect(store.draft).toBe('edited')
})

test.each(['messageReceiptMissing', 'messageReceiptUnverifiable'] as const)('keeping a draft after %s clears the receipt and preserves edits', async (code) => {
  const send = jest.fn<typeof api.sendMessage>()
    .mockRejectedValueOnce(new AppError('messageDeliveryUnknown'))
    .mockResolvedValueOnce({ thread, turnId: '1', live: { approvals: [], revision: 0 } })
  const lookup = jest.fn(async () => { throw new AppError(code) })
  const { store } = await openConnectedInbox(async () => history(1, 0, null), undefined, {
    sendMessage: send, messageReceipt: lookup,
  })
  store.draft = 'original'
  await store.sendMessage()
  expect(store.canKeepDraft).toBe(false)
  store.keepDraft()
  expect(store.deliveryPhase).toBe('unconfirmed')
  const file = new File(['draft attachment'], 'draft.txt')
  store.draft = 'edited'
  store.attachFiles([file])
  await store.checkDelivery()
  expect(store.canKeepDraft).toBe(true)
  store.keepDraft()
  expect(store.deliveryPhase).toBeUndefined()
  expect(store.canSend).toBe(true)
  expect(store.draft).toBe('edited')
  expect(store.draftFiles).toEqual([file])
  expect(send).toHaveBeenCalledTimes(1)

  await store.sendMessage()
  expect(send.mock.calls[1]?.[1]).toBe('edited')
  expect(send.mock.calls[1]?.[3]).toEqual([file])
  expect(send.mock.calls[1]?.[5]).not.toBe(send.mock.calls[0]?.[5])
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
  await store.loadEarlierTurns()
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
  await store.loadEarlierTurns()
  current = history(28, 52, 'before-28')
  stream.onopen()
  await Bun.sleep(0)
  expect(store.turns.map(({ id }) => id)).toEqual(history(1, 52, null).turns.toReversed().map(({ id }) => id))
  expect(store.turnCursor).toBeNull()
})

test('a failed send restores its draft even after navigating to a different draft', async () => {
  const sent = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  api.sendMessage = (_workspace, _text, _threadId, _files, generation) => {
    expect(generation).toEqual({ model: 'second', effort: 'high', approvalPolicy: 'on-request' })
    return sent.promise
  }
  const { store, router } = await openConnectedInbox(async () => history(1, 0, null))
  const attachment = new File(['sample'], 'sample.txt')
  store.draftGeneration = { model: 'second', effort: 'high' }
  store.draft = '  first draft  '
  store.attachFiles([attachment])
  const sending = store.sendMessage()
  await router.push({ name: 'threads', params: { backend: 'codex', workspaceId: workspace.id } })
  store.draft = 'another draft'
  expect(store.draftGeneration).toEqual({})
  sent.reject(new Error('send failed'))
  await sending
  expect(store.draft).toBe('another draft')
  await router.push({ name: 'thread', params: { backend: 'codex', workspaceId: workspace.id, threadId: thread.id } })
  expect(store.draft).toBe('  first draft  ')
  expect(store.draftFiles).toEqual([attachment])
  expect(store.draftGeneration).toEqual({ model: 'second', effort: 'high' })
  expect(store.outgoingMessage).toBeUndefined()
})

test('agents in the same workspace keep separate routes, threads, drafts, and live events', async () => {
  const restoreStorage = mockStorage()
  try {
    const opencode = { ...thread, backend: 'opencode' as const, name: 'OpenCode thread' }
    const { store, router, streams } = await openInbox(
      async ({ backend }) => ({ ...history(1, 0, null), thread: backend === 'codex' ? thread : opencode }),
      undefined,
      { listThreads: async ({ backend }) => ({ data: [backend === 'codex' ? thread : opencode], nextCursor: null }) },
    )
    expect(store.selectedThread?.backend).toBe('codex')
    store.draft = 'Codex draft'

    await store.setWorkspaceAgent(workspace.id, 'opencode')
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/opencode/threads')
    expect(store.threads.map(({ backend }) => backend)).toEqual(['opencode'])
    await store.openThread(thread.id)
    expect(router.currentRoute.value.params.backend).toBe('opencode')
    expect(store.selectedThread?.name).toBe(opencode.name)
    expect(store.draft).toBe('')
    store.draft = 'OpenCode draft'
    streams[0]!.publish({
      type: 'live', threadId: thread.id, live: { turn: turn(2, 'inProgress'), approvals: [], revision: 10 },
    })
    expect(store.active).toBe(false)

    await store.setWorkspaceAgent(workspace.id, 'codex')
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads/thread')
    expect(store.draft).toBe('Codex draft')
    await store.setWorkspaceAgent(workspace.id, 'opencode')
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/opencode/threads/thread')
    expect(store.draft).toBe('OpenCode draft')
  } finally {
    restoreStorage()
  }
})

test('an unavailable Agent cannot be selected and its saved route falls back to an installed Agent', async () => {
  const restoreStorage = mockStorage(new Map([[storageKeys.workspaceAgent(workspace.id), 'devin']]))
  try {
    const loads: string[] = []
    const { store, router } = await openInbox(
      async () => history(1, 0, null),
      '/workspaces/work/agents/devin/threads/unavailable',
      {
        backendAvailability: async () => ({ codex: false, opencode: true, devin: false }),
        listThreads: async ({ backend }) => {
          loads.push(backend)
          return { data: [], nextCursor: null }
        },
      },
    )
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/opencode/threads')
    await store.setWorkspaceAgent(workspace.id, 'devin')
    await store.setWorkspaceAgent(workspace.id, 'codex')
    expect(store.activeBackend).toBe('opencode')
    expect(loads).toEqual(['opencode'])
  } finally {
    restoreStorage()
  }
})

test('a workspace stays usable for navigation until an Agent becomes available', async () => {
  const restoreStorage = mockStorage()
  try {
    const { store, router, streams } = await openInbox(async () => history(1, 0, null), '/', {
      backendAvailability: async () => ({ codex: false, opencode: false, devin: false }),
    })
    expect(store.activeWorkspaceId).toBe(workspace.id)
    expect(store.hasActiveBackend).toBe(false)
    expect(streams).toHaveLength(0)
    await store.openDraft()
    expect(router.currentRoute.value.fullPath).toBe('/')

    api.backendAvailability = async () => ({ codex: true, opencode: false, devin: false })
    await store.refreshBackendAvailability(new AbortController().signal)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
    expect(store.hasActiveBackend).toBe(true)
    expect(streams).toHaveLength(1)

    api.backendAvailability = async () => ({ codex: false, opencode: false, devin: false })
    await store.refreshBackendAvailability(new AbortController().signal)
    expect(router.currentRoute.value.fullPath).toBe('/')
    expect(store.threads).toEqual([])
    expect(streams[0]!.readyState).toBe(streams[0]!.CLOSED)
  } finally {
    restoreStorage()
  }
})

test('a fallback Agent preserves the workspace preference for the next visit', async () => {
  const key = storageKeys.workspaceAgent(workspace.id)
  const stored = new Map([[key, 'opencode']])
  const restoreStorage = mockStorage(stored)
  try {
    const other = { id: 'other', path: '/other' }
    const { store, router } = await openInbox(
      async () => history(1, 0, null),
      '/workspaces/work/agents/opencode/threads',
      {
        backendAvailability: async () => ({ codex: true, opencode: false, devin: false }),
        workspaces: async () => ({ workspaces: [workspace, other], defaultId: workspace.id }),
      },
    )
    expect(store.workspaceAgent(workspace.id)).toBe('codex')
    expect(store.workspaceAgentPreference(workspace.id)).toBe('opencode')
    expect(stored.get(key)).toBe('opencode')

    api.backendAvailability = async () => ({ codex: true, opencode: true, devin: false })
    await store.refreshBackendAvailability(new AbortController().signal)
    expect(store.activeBackend).toBe('codex')
    await store.switchWorkspace(other.id)
    await store.switchWorkspace(workspace.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/opencode/threads')

    await store.setWorkspaceAgent(workspace.id, 'codex')
    expect(stored.get(key)).toBe('codex')
  } finally {
    restoreStorage()
  }
})

test('ACP completion refreshes native history and late snapshots cannot restore the temporary reply', async () => {
  const acpThread = { ...thread, backend: 'opencode' as const }
  const { store, stream } = await openConnectedInbox(
    async () => ({ ...history(1, 0, null), thread: acpThread }),
    '/workspaces/work/agents/opencode/threads/thread',
  )
  const persisted = { ...turn(2, 'recorded'), messages: [{ id: 'reply', role: 'assistant' as const, text: 'Canonical reply' }] }
  const temporary = { ...turn(1), messages: [{ ...persisted.messages[0], text: 'Streamed reply' }] }
  const completed = { approvals: [], revision: 2, turnIsTransient: true as const, turn: temporary }
  const reading = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => reading.promise
  stream.publish({ type: 'live', threadId: thread.id, live: { ...completed, revision: 1, turn: { ...temporary, status: 'inProgress' } } })
  stream.publish({ type: 'live', threadId: thread.id, live: completed })
  expect(store.allTurns).toEqual([temporary])
  reading.reject(new Error('Agent unavailable'))
  await Promise.resolve()
  expect(store.threadHistoryError?.message).toBe('Agent unavailable')
  expect(store.allTurns).toEqual([temporary])

  api.getThreadHistory = async () => ({
    ...history(1, 0, null), thread: acpThread, turns: [persisted],
    live: { approvals: [], revision: 2, storedTurnId: temporary.id },
  })
  await store.refreshThreadHistory()
  expect(store.allTurns).toEqual([persisted])
  stream.publish({ type: 'live', threadId: thread.id, live: completed })
  expect(store.allTurns).toEqual([persisted])

  const next = turn(3, 'inProgress')
  stream.publish({ type: 'live', threadId: thread.id, live: { approvals: [], revision: 3, turnIsTransient: true, turn: next } })
  expect(store.allTurns).toEqual([persisted, next])
})

test('ACP keeps a reply absent from replay without repeatedly reading history', async () => {
  const acpThread = { ...thread, backend: 'opencode' as const }
  const { store } = await openConnectedInbox(
    async () => ({ ...history(1, 0, null), thread: acpThread }),
    '/workspaces/work/agents/opencode/threads/thread',
  )
  const completed = { approvals: [], revision: 2, turnIsTransient: true as const, turn: turn(1, 'interrupted') }
  const result = { ...history(1, 0, null, completed), thread: acpThread }
  const reading = jest.fn<() => Promise<ThreadHistory>>()
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce(result)
    .mockImplementation(() => Promise.withResolvers<ThreadHistory>().promise)
  api.getThreadHistory = reading

  await store.refreshThreadHistory()
  await Promise.resolve()
  expect(store.allTurns).toEqual([completed.turn])
  expect(reading).toHaveBeenCalledTimes(2)
})

test('ACP accepts new live replies after reconnecting to a restarted server while replay is pending', async () => {
  const acpThread = { ...thread, backend: 'opencode' as const }
  const { store, stream } = await openConnectedInbox(
    async () => ({ ...history(1, 0, null), thread: acpThread }),
    '/workspaces/work/agents/opencode/threads/thread',
  )
  const oldRead = Promise.withResolvers<ThreadHistory>()
  api.getThreadHistory = () => oldRead.promise
  stream.publish({
    type: 'live', threadId: thread.id,
    live: { approvals: [], revision: 25, turnIsTransient: true, turn: turn(1) },
  })
  const saved = { ...history(1, 1, null), thread: acpThread }
  api.getThreadHistory = async () => saved
  stream.onopen()
  await Promise.resolve()
  oldRead.resolve(saved)
  expect(store.allTurns).toEqual(saved.turns)

  const next = turn(2, 'inProgress')
  stream.publish({
    type: 'live', threadId: thread.id,
    live: { approvals: [], revision: 1, turnIsTransient: true, turn: next },
  })
  expect(store.allTurns).toEqual([...saved.turns, next])
})

test('a dispatched ACP draft can be stopped before acceptance and stays a draft if rejected', async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const { store, stream, router } = await openConnectedInbox(
    async () => history(1, 0, null),
    '/workspaces/work/agents/opencode/draft',
  )
  let receipt: string | undefined
  let stopped: string | undefined
  api.sendMessage = (_scope, _text, _id, _files, _options, id) => {
    receipt = id
    return response.promise
  }
  api.interruptThread = async (_scope, id) => { stopped = id }
  store.draft = 'Draft to keep'
  const sending = store.sendMessage()
  expect(receipt).toBeDefined()
  stream.publish({
    type: 'live', threadId: 'dispatch-only',
    live: { revision: 1, approvals: [], pendingTurn: { id: 'pending', receiptId: receipt } },
  })
  expect(store.active).toBe(true)
  await store.interruptThread()
  expect(stopped).toBe('dispatch-only')
  response.reject(new Error('Agent rejected the prompt'))
  await sending
  expect(store.active).toBe(false)
  expect(store.draft).toBe('Draft to keep')
  expect(router.currentRoute.value.name).toBe('draft')
})

test('an ACP draft with an uncertain response can still be stopped and checks its original receipt', async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  let receipt: string | undefined
  const interruptThread = jest.fn(async () => {})
  const messageReceipt = jest.fn(async () => ({ thread, turnId: 'pending', live: { revision: 2, approvals: [] } }))
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null), '/workspaces/work/agents/opencode/draft', {
    sendMessage: (_scope, _text, _id, _files, _options, id) => {
      receipt = id
      return response.promise
    },
    interruptThread,
    messageReceipt,
  })
  store.draft = 'keep this'
  const sent = store.sendMessage()
  stream.publish({
    type: 'live', threadId: 'dispatch-only',
    live: { revision: 1, approvals: [], pendingTurn: { id: 'pending', receiptId: receipt } },
  })
  response.reject(new AppError('messageDeliveryUnknown'))
  await sent
  expect(store.draftSending).toBe(false)
  expect(store.canStop).toBe(true)
  store.draft = 'edited'
  await store.sendMessage()
  expect(store.canStop).toBe(true)
  expect(store.canSend).toBe(false)
  await store.interruptThread()
  expect(interruptThread).toHaveBeenCalledWith({ workspaceId: workspace.id, backend: 'opencode' }, 'dispatch-only', 'pending')
  stream.publish({ type: 'live', threadId: 'dispatch-only', live: { revision: 2, approvals: [] } })
  expect(store.canStop).toBe(false)
  await store.checkDelivery()
  expect(messageReceipt).toHaveBeenCalledWith({ workspaceId: workspace.id, backend: 'opencode' }, receipt)
})

test('reconnect checks the receipt of a draft that finished while offline', async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const send = jest.fn<typeof api.sendMessage>(() => response.promise)
  const completed = { approvals: [], revision: 2, turn: turn(1) }
  const created = { ...thread, backend: 'opencode' as const }
  const messageReceipt = jest.fn(async () => ({ thread: created, turnId: '1', live: completed }))
  const { store, stream, streams, router } = await openConnectedInbox(
    async () => ({ ...history(1, 1, null, completed), thread: created }),
    '/workspaces/work/agents/opencode/draft',
    { sendMessage: send, messageReceipt },
  )

  store.draft = 'run'
  const sending = store.sendMessage()
  const receipt = send.mock.calls[0]?.[5]
  stream.publish({
    type: 'live', threadId: thread.id,
    live: { approvals: [], revision: 1, pendingTurn: { id: '1', receiptId: receipt } },
  })
  stream.onerror()
  response.reject(new AppError('messageDeliveryUnknown'))
  await sending
  expect(store.canStop).toBe(true)
  store.reconnectEvents()
  streams[1]!.onopen()
  await Bun.sleep(0)
  expect(messageReceipt).toHaveBeenCalledWith({ workspaceId: workspace.id, backend: 'opencode' }, receipt)
  expect(messageReceipt).toHaveBeenCalledTimes(1)
  expect(router.currentRoute.value.params.threadId).toBe(thread.id)
  expect(store.canStop).toBe(false)
  expect(store.deliveryPhase).toBeUndefined()
})

test('a draft receipt recovered on reconnect updates the list without reopening the chat', async () => {
  const created = { ...thread, id: 'created' }
  const messageReceipt = jest.fn(async () => ({ thread: created, turnId: '1', live: { revision: 1, approvals: [] } }))
  const { store, stream, streams, router } = await openConnectedInbox(
    async () => history(1, 0, null),
    '/workspaces/work/agents/codex/draft',
    { sendMessage: async () => { throw new AppError('messageDeliveryUnknown') }, messageReceipt },
  )
  store.draft = 'run'
  await store.sendMessage()
  await store.showThreadList()
  const stale = Promise.withResolvers<Awaited<ReturnType<typeof api.listThreads>>>()
  const fresh = Promise.withResolvers<Awaited<ReturnType<typeof api.listThreads>>>()
  const list = jest.fn<typeof api.listThreads>().mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise)
  api.listThreads = list
  stream.onerror()
  store.reconnectEvents()
  streams[1]!.onopen()
  await Bun.sleep(0)

  expect(messageReceipt).toHaveBeenCalledTimes(1)
  expect(router.currentRoute.value.name).toBe('threads')
  expect(store.threads).toContainEqual(created)
  expect(store.deliveryPhase).toBeUndefined()
  expect(list).toHaveBeenCalledTimes(2)
  expect(list.mock.calls[0]?.[3]?.aborted).toBe(true)
  stale.resolve({ data: [thread], nextCursor: null })
  await Bun.sleep(0)
  expect(store.threads).toContainEqual(created)

  fresh.resolve({ data: [{ ...created, name: 'From the agent' }, thread], nextCursor: null })
  await Bun.sleep(0)
  expect(store.threads[0]).toMatchObject({ id: created.id, name: 'From the agent' })
})

test('a pending receipt response cannot restore a stop target after a newer completion event', async () => {
  const send = jest.fn<typeof api.sendMessage>().mockRejectedValue(new AppError('messageDeliveryUnknown'))
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof api.messageReceipt>>>()
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null), '/workspaces/work/agents/opencode/draft', {
    sendMessage: send, messageReceipt: () => lookup.promise,
  })
  store.draft = 'run'
  await store.sendMessage()
  const receipt = send.mock.calls[0]?.[5]
  const checking = store.checkDelivery()
  stream.publish({
    type: 'live', threadId: thread.id,
    live: { approvals: [], revision: 2, turn: turn(1), turnReceiptId: receipt },
  })
  lookup.resolve({
    status: 'pending',
    snapshot: { threadId: thread.id, live: { revision: 1, approvals: [], pendingTurn: { id: '1', receiptId: receipt } } },
  })
  await checking
  expect(store.canStop).toBe(false)
})

test('draft receipt snapshots can supply and clear stop state without SSE', async () => {
  const send = jest.fn<typeof api.sendMessage>().mockRejectedValue(new AppError('messageDeliveryUnknown'))
  const messageReceipt = jest.fn<typeof api.messageReceipt>()
  const { store } = await openConnectedInbox(async () => history(1, 0, null), '/workspaces/work/agents/opencode/draft', {
    sendMessage: send, messageReceipt,
  })
  store.draft = 'run'
  await store.sendMessage()
  const receiptId = send.mock.calls[0]?.[5]
  messageReceipt
    .mockResolvedValueOnce({
      status: 'pending',
      snapshot: { threadId: thread.id, live: { revision: 1, approvals: [], pendingTurn: { id: '1', receiptId } } },
    })
    .mockResolvedValueOnce({ status: 'pending', snapshot: { threadId: thread.id, live: { revision: 2, approvals: [] } } })
  await store.checkDelivery()
  expect(store.canStop).toBe(true)
  await store.checkDelivery()
  expect(store.canStop).toBe(false)
})

test('a receipt captured before completion cannot override a newer history snapshot', async () => {
  const send = jest.fn<typeof api.sendMessage>().mockRejectedValue(new AppError('messageDeliveryUnknown'))
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof api.messageReceipt>>>()
  let snapshot: LiveThread = { revision: 0, approvals: [] }
  const { store, stream } = await openConnectedInbox(async () => history(1, 0, null, snapshot), undefined, {
    sendMessage: send, messageReceipt: () => lookup.promise,
  })
  store.draft = 'run'
  const sending = store.sendMessage()
  const receiptId = send.mock.calls[0]?.[5]
  const pending = { revision: 1, approvals: [], pendingTurn: { id: '1', receiptId } }
  stream.publish({ type: 'live', threadId: thread.id, live: pending })
  await sending
  expect(store.canStop).toBe(true)

  const checking = store.checkDelivery()
  snapshot = { revision: 2, approvals: [], turn: turn(1), turnReceiptId: receiptId }
  await store.refreshThreadHistory()
  lookup.resolve({ status: 'pending', snapshot: { threadId: thread.id, live: pending } })
  await checking
  expect(store.live.turn?.status).toBe('completed')
  expect(store.canStop).toBe(false)
  expect(store.active).toBe(false)
})

test('a pending ACP draft can be stopped after switching agents and does not block Codex', async () => {
  const opencode = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const codex = Promise.withResolvers<Awaited<ReturnType<typeof api.sendMessage>>>()
  const { store, stream, streams } = await openConnectedInbox(
    async () => history(1, 0, null),
    '/workspaces/work/agents/opencode/draft',
    { listThreads: async () => ({ data: [], nextCursor: null, canList: false }) },
  )
  const receiptIds = new Map<string, string | undefined>()
  api.sendMessage = ({ backend }, _text, _id, _files, _options, receipt) => {
    receiptIds.set(backend, receipt)
    return (backend === 'opencode' ? opencode : codex).promise
  }
  const stopped: string[] = []
  api.interruptThread = async ({ backend }, id) => { stopped.push(backend + '/' + id) }
  store.draft = 'OpenCode request'
  expect(store.canSend).toBe(true)
  const sendingOpenCode = store.sendMessage()
  await store.setWorkspaceAgent(workspace.id, 'codex')
  streams.at(-1)!.onopen()
  await store.openDraft()
  store.draft = 'Codex request'
  expect(store.canSend).toBe(true)
  const sendingCodex = store.sendMessage()
  const pending: ThreadEvent = {
    type: 'live', threadId: 'dispatch-only',
    live: { revision: 1, approvals: [], pendingTurn: { id: 'pending', receiptId: receiptIds.get('opencode') } },
  }
  stream.publish(pending)
  expect(store.active).toBe(false)
  await store.setWorkspaceAgent(workspace.id, 'opencode')
  streams.at(-1)!.onopen()
  streams.at(-1)!.publish(pending)
  await store.openDraft()
  expect(store.active).toBe(true)
  await store.interruptThread()
  expect(stopped).toEqual(['opencode/dispatch-only'])
  opencode.reject(new Error('Agent rejected the prompt'))
  await sendingOpenCode
  expect(store.draft).toBe('OpenCode request')
  await store.setWorkspaceAgent(workspace.id, 'codex')
  streams.at(-1)!.onopen()
  await store.openDraft()
  expect(store.draftSending).toBe(true)
  codex.reject(new Error('Agent rejected the prompt'))
  await sendingCodex
  expect(store.draft).toBe('Codex request')
})

test('setting the agent for another workspace saves the choice without leaving the current workspace', async () => {
  const restoreStorage = mockStorage()
  try {
    const other = { id: 'other', path: '/other' }
    const { store, router } = await openInbox(
      async () => history(1, 0, null),
      '/workspaces/work/agents/codex/threads',
      { workspaces: async () => ({ workspaces: [workspace, other], defaultId: workspace.id }) },
    )
    await store.setWorkspaceAgent(other.id, 'opencode')
    expect(store.workspaceAgent(other.id)).toBe('opencode')
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/work/agents/codex/threads')
    await store.switchWorkspace(other.id)
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/other/agents/opencode/threads')
  } finally {
    restoreStorage()
  }
})
