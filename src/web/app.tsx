import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ArrowLeft, ArrowUp, Check, ChevronDown, CircleAlert, Inbox, MessageCircle,
  Pencil, Plus, Search, Square, Terminal, X,
} from '@lucide/vue'
import type { LiveThread, Thread, Turn } from '../shared/chat.ts'
import { api } from './api.ts'

const titleFor = (thread: Thread) => thread.name || thread.preview || 'New conversation'
const routeThread = () => new URLSearchParams(location.hash.slice(1)).get('thread')
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const byId = <T extends { id: string }>(entries: T[]) => [...new Map(entries.map((entry) => [entry.id, entry])).values()]

function formatDate(timestamp: number) {
  const date = new Date(timestamp * 1000)
  return new Intl.DateTimeFormat(undefined, date.toDateString() === new Date().toDateString()
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric' }).format(date)
}

function MessageBody({ text }: { text: string }) {
  return <>{text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g).map((part, index) => {
    if (!part.startsWith('```')) return <span key={index}>{part}</span>
    const newline = part.indexOf('\n')
    const language = part.slice(3, newline)
    return (
      <div class="code-block" key={index}>
        {language && <span>{language}</span>}
        <pre><code>{part.slice(newline + 1).replace(/```$/, '').trimEnd()}</code></pre>
      </div>
    )
  })}</>
}

export const App = defineComponent({
  name: 'CodexInbox',
  setup() {
    const workspace = ref('')
    const threads = ref<Thread[]>([])
    const threadCursor = ref<string | null>(null)
    const selectedId = ref<string | null>(routeThread())
    const selected = ref<Thread>()
    const turns = ref<Turn[]>([])
    const turnCursor = ref<string | null>(null)
    const live = ref<LiveThread>({ approvals: [], revision: 0 })
    const filter = ref('')
    const draft = ref('')
    const pending = ref<{ version: number; text: string }>()
    const navigation = ref(0)
    const pendingMessage = computed(() => pending.value?.version === navigation.value ? pending.value.text : '')
    const connection = ref<'connecting' | 'online' | 'offline'>('connecting')
    const error = ref('')
    const sending = ref(false)
    const loading = ref(false)
    const loadingOlder = ref(false)
    const mobileChat = ref(Boolean(selectedId.value))
    const editing = ref(false)
    const name = ref('')
    const transcript = ref<HTMLElement>()
    const composer = ref<HTMLTextAreaElement>()
    let events: EventSource | undefined
    let listTimer: ReturnType<typeof setTimeout> | undefined
    let initialConnection = true
    let pageCount = 1

    const visibleThreads = computed(() => {
      const query = filter.value.trim().toLowerCase()
      return threads.value.filter((thread) => `${titleFor(thread)} ${thread.preview}`.toLowerCase().includes(query))
    })
    const active = computed(() => live.value.turn?.status === 'inProgress')
    const allTurns = computed(() => byId([...turns.value, ...(live.value.turn ? [live.value.turn] : [])]))
    const messages = computed(() => allTurns.value.flatMap((turn) => turn.messages).filter((message) => message.text))
    const workspaceName = computed(() => workspace.value.split('/').filter(Boolean).at(-1) || workspace.value)
    const threadTitle = computed(() => selected.value ? titleFor(selected.value) : 'New conversation')

    function acceptLive(state: LiveThread) {
      if (state.revision >= live.value.revision) live.value = state
    }

    async function refreshList() {
      let cursor: string | null = null
      const entries: Thread[] = []
      for (let page = 0; page < pageCount; page++) {
        const result = await api.threads(cursor ?? undefined)
        entries.push(...result.data)
        cursor = result.nextCursor
        if (!cursor) break
      }
      threads.value = entries
      threadCursor.value = cursor
    }

    function syncList() {
      clearTimeout(listTimer)
      listTimer = setTimeout(() => void refreshList().catch((cause) => error.value = errorText(cause)), 350)
    }

    async function openThread(id: string | null) {
      const version = ++navigation.value
      selectedId.value = id
      selected.value = threads.value.find((thread) => thread.id === id)
      live.value = { approvals: [], revision: 0 }
      turns.value = []
      turnCursor.value = null
      draft.value = ''
      editing.value = false
      error.value = ''
      loading.value = Boolean(id)
      mobileChat.value = true
      if (!id) {
        await nextTick()
        composer.value?.focus()
        return
      }
      try {
        const history = await api.history(id)
        if (version !== navigation.value) return
        selected.value = history.thread
        turns.value = history.turns.reverse()
        turnCursor.value = history.nextCursor
        acceptLive(history.live)
        await scrollDown()
      } catch (cause) {
        if (version === navigation.value) error.value = errorText(cause)
      } finally {
        if (version === navigation.value) loading.value = false
      }
    }

    function navigate(id: string | null) {
      const hash = id ? '#' + new URLSearchParams({ thread: id }) : ''
      history.pushState(null, '', location.pathname + location.search + hash)
      void openThread(id)
    }

    function browserNavigate() {
      const id = routeThread()
      if (id !== selectedId.value) void openThread(id)
    }

    async function scrollDown() {
      await nextTick()
      const view = transcript.value
      if (view) view.scrollTop = view.scrollHeight
    }

    watch(messages, () => {
      const view = transcript.value
      if (view && view.scrollHeight - view.scrollTop - view.clientHeight < 100) void scrollDown()
    })

    async function loadEarlier() {
      const id = selectedId.value
      const cursor = turnCursor.value
      if (!id || !cursor || loadingOlder.value) return
      const version = navigation.value
      loadingOlder.value = true
      try {
        const earlier = await api.history(id, cursor)
        if (version !== navigation.value) return
        const view = transcript.value
        const height = view?.scrollHeight ?? 0
        const top = view?.scrollTop ?? 0
        turns.value = byId([...earlier.turns.reverse(), ...turns.value])
        turnCursor.value = earlier.nextCursor
        await nextTick()
        if (view && version === navigation.value) view.scrollTop = top + view.scrollHeight - height
      } catch (cause) {
        if (version === navigation.value) error.value = errorText(cause)
      } finally {
        loadingOlder.value = false
      }
    }

    async function send() {
      const text = draft.value.trim()
      if (!text || sending.value || active.value || loading.value) return
      const id = selectedId.value
      const version = navigation.value
      sending.value = true
      pending.value = { version, text }
      draft.value = ''
      error.value = ''
      void scrollDown()
      try {
        const result = await api.send(text, id ?? undefined)
        if (version === navigation.value) {
          if (!id) {
            selectedId.value = result.thread.id
            selected.value = result.thread
            history.replaceState(null, '', '#' + new URLSearchParams({ thread: result.thread.id }))
          }
          acceptLive(result.live)
          // A later reply may finish between the POST response and the stream reconnect.
          void refreshCurrent(result.thread.id, version).catch((cause) => {
            if (version === navigation.value) error.value = errorText(cause)
          })
        }
        syncList()
      } catch (cause) {
        if (version === navigation.value) {
          if (!draft.value) draft.value = text
          error.value = errorText(cause)
        }
      } finally {
        sending.value = false
        pending.value = undefined
        if (version === navigation.value) void scrollDown()
      }
    }

    async function refreshCurrent(id: string, version = navigation.value) {
      const result = await api.history(id)
      if (version !== navigation.value || id !== selectedId.value) return
      selected.value = result.thread
      turns.value = byId([...turns.value, ...result.turns.reverse()])
      // Keep the earlier cursor when the user has already paged back.
      if (!turnCursor.value && turns.value.length <= result.turns.length) turnCursor.value = result.nextCursor
      acceptLive(result.live)
    }

    function connect() {
      events = new EventSource('/api/events')
      events.onopen = () => {
        connection.value = 'online'
        if (initialConnection) {
          initialConnection = false
        } else {
          live.value = { ...live.value, revision: 0 }
          void refreshList().catch((cause) => error.value = errorText(cause))
          const id = selectedId.value
          if (id) void refreshCurrent(id).catch((cause) => error.value = errorText(cause))
        }
      }
      events.onerror = () => { connection.value = 'offline' }
      events.onmessage = (event) => {
        const payload: { threadId: string; live: LiveThread } = JSON.parse(event.data)
        if (payload.threadId === selectedId.value) {
          const previous = live.value.turn
          if (previous && previous.id !== payload.live.turn?.id) turns.value = byId([...turns.value, previous])
          acceptLive(payload.live)
        }
        if (payload.live.turn?.status !== 'inProgress') syncList()
      }
    }

    onMounted(() => {
      connect()
      window.addEventListener('popstate', browserNavigate)
      void api.workspace().then((result) => workspace.value = result.workspace).catch((cause) => error.value = errorText(cause))
      void refreshList().catch((cause) => error.value = errorText(cause))
      if (selectedId.value) void openThread(selectedId.value)
    })
    onUnmounted(() => {
      events?.close()
      clearTimeout(listTimer)
      window.removeEventListener('popstate', browserNavigate)
    })

    async function act(action: () => Promise<unknown>) {
      error.value = ''
      try { await action() } catch (cause) { error.value = errorText(cause) }
    }

    function beginRename() {
      name.value = threadTitle.value
      editing.value = true
      void nextTick(() => document.querySelector<HTMLInputElement>('.rename-input')?.select())
    }

    function rename(event: Event) {
      event.preventDefault()
      const id = selectedId.value
      const title = name.value.trim()
      if (!id || !title) return
      void act(async () => {
        await api.rename(id, title)
        if (selectedId.value === id && selected.value) {
          selected.value = { ...selected.value, name: title }
          editing.value = false
        }
        await refreshList()
      })
    }

    return () => (
      <main class={['shell', mobileChat.value && 'show-chat']}>
        <aside class="sidebar" aria-label="Conversations">
          <div class="sidebar-heading">
            <span class="brand-icon"><Inbox size={21} stroke-width={2.2} /></span>
            <span class="brand">codex-inbox</span>
          </div>
          <div class="sidebar-tools">
            <button class="new-button" onClick={() => navigate(null)}><Plus size={17} /> New conversation</button>
            <label class="search">
              <Search size={16} />
              <input aria-label="Filter loaded conversations" placeholder="Filter conversations" value={filter.value}
                onInput={(event) => filter.value = (event.target as HTMLInputElement).value} />
            </label>
          </div>
          <nav class="thread-list" aria-label="Recent conversations">
            {visibleThreads.value.map((thread) => (
              <button class={['thread', selectedId.value === thread.id && 'is-selected']} key={thread.id}
                aria-current={selectedId.value === thread.id ? 'page' : undefined}
                onClick={() => navigate(thread.id)}>
                <span class="thread-icon"><MessageCircle size={17} /></span>
                <span class="thread-copy"><strong>{titleFor(thread)}</strong>
                  {thread.preview && thread.preview !== titleFor(thread) && <small>{thread.preview}</small>}</span>
                <time datetime={new Date(thread.updatedAt * 1000).toISOString()}>{formatDate(thread.updatedAt)}</time>
              </button>
            ))}
            {!visibleThreads.value.length && <p class="no-threads">{filter.value ? 'No matching conversations.' : 'No conversations yet.'}</p>}
            {threadCursor.value && <button class="quiet-button more-threads" onClick={() => {
              pageCount++
              void act(refreshList)
            }}>Load more <ChevronDown size={15} /></button>}
          </nav>
          <div class="sidebar-bottom">
            <span class="workspace-icon"><Terminal size={16} /></span>
            <span class="workspace-name" title={workspace.value}>{workspaceName.value || 'Workspace'}</span>
            <span class={['connection', connection.value]} role="status">{{
              online: 'Connected', offline: 'Reconnecting', connecting: 'Connecting',
            }[connection.value]}</span>
          </div>
        </aside>

        <section class="chat" aria-label="Chat">
          <header class="chat-heading">
            <button class="icon-button mobile-back" title="Conversations" aria-label="Back to conversations"
              onClick={() => mobileChat.value = false}><ArrowLeft size={19} /></button>
            {editing.value ? (
              <form class="rename" onSubmit={rename}>
                <input class="rename-input" aria-label="Conversation title" value={name.value} maxlength={120}
                  onInput={(event) => name.value = (event.target as HTMLInputElement).value}
                  onKeydown={(event) => { if (event.key === 'Escape') editing.value = false }} />
                <button class="icon-button" type="submit" aria-label="Save title"><Check size={18} /></button>
                <button class="icon-button" type="button" aria-label="Cancel rename"
                  onClick={() => editing.value = false}><X size={18} /></button>
              </form>
            ) : (
              <>
                <h1 title={threadTitle.value}>{threadTitle.value}</h1>
                {selectedId.value && selected.value && <button class="icon-button" title="Rename conversation"
                  aria-label="Rename conversation" onClick={beginRename}><Pencil size={16} /></button>}
              </>
            )}
          </header>

          <div class="transcript" ref={transcript}>
            {loading.value ? <p class="loading" role="status">Loading conversation…</p> : (
              <>
                {turnCursor.value && <button class="quiet-button earlier" onClick={() => void loadEarlier()}
                  disabled={loadingOlder.value}>{loadingOlder.value ? 'Loading…' : 'Load earlier messages'}</button>}
                {!messages.value.length && !pendingMessage.value && !active.value && (
                  <div class="empty-chat">
                    <div class="empty-icon"><Inbox size={44} stroke-width={1.4} /></div>
                    <h2>Start a conversation</h2>
                    <p>Send a message to Codex to work in this workspace.</p>
                  </div>
                )}
                <div class="messages" aria-label="Messages">
                  {messages.value.map((message) => (
                    <article class={['message', message.role]} key={message.id}
                      aria-label={message.role === 'user' ? 'You' : 'Codex'}>
                      {message.role === 'assistant' && <span class="avatar"><Terminal size={17} /></span>}
                      <div class="bubble"><MessageBody text={message.text} /></div>
                    </article>
                  ))}
                  {pendingMessage.value && !messages.value.some((message) =>
                    live.value.turn?.messages.some((entry) => entry.id === message.id && entry.role === 'user' && entry.text === pendingMessage.value)) &&
                    <article class="message user pending" aria-label="Sending"><div class="bubble">{pendingMessage.value}</div></article>}
                  {active.value && <p class="working" role="status"><i /> Codex is working</p>}
                  {live.value.turn?.error && <p role="alert" class="turn-error">{live.value.turn.error}</p>}
                </div>
              </>
            )}
          </div>

          <div class="composer-zone">
            {live.value.approvals.map((approval) => (
              <div class="approval" key={approval.id}>
                <strong>{approval.title}</strong>
                {approval.reason && <p>{approval.reason}</p>}
                {approval.command && <pre>{approval.command}</pre>}
                <div class="approval-actions">
                  <button class="quiet-button" onClick={() => {
                    if (selectedId.value) void act(() => api.decide(selectedId.value!, approval.id, false))
                  }}>Decline</button>
                  <button class="small-primary" onClick={() => {
                    if (selectedId.value) void act(() => api.decide(selectedId.value!, approval.id, true))
                  }}>Allow once</button>
                </div>
              </div>
            ))}
            {error.value && <div class="error" role="alert"><CircleAlert size={16} /><span>{error.value}</span>
              <button class="icon-button" aria-label="Dismiss error" onClick={() => error.value = ''}><X size={15} /></button></div>}
            <form class="composer" onSubmit={(event) => { event.preventDefault(); void send() }}>
              <textarea ref={composer} rows={2} maxlength={32000} aria-label="Message Codex" placeholder="Message Codex…"
                value={draft.value} onInput={(event) => draft.value = (event.target as HTMLTextAreaElement).value}
                onKeydown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
                    event.preventDefault()
                    void send()
                  }
                }} />
              {active.value ? <button class="send-button stop" type="button" aria-label="Stop reply" title="Stop reply"
                onClick={() => { if (selectedId.value) void act(() => api.interrupt(selectedId.value!)) }}><Square size={15} fill="currentColor" /></button>
                : <button class="send-button" type="submit" aria-label="Send message" title="Send message"
                  disabled={!draft.value.trim() || loading.value || sending.value}><ArrowUp size={20} /></button>}
            </form>
          </div>
        </section>
      </main>
    )
  },
})
