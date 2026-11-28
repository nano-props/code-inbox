import type { LiveThread, Page, Thread, Turn } from '../shared/chat.ts'

export interface History {
  thread: Thread
  turns: Turn[]
  nextCursor: string | null
  live: LiveThread
}

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch('/api' + path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(payload?.error || `Request failed (${response.status})`)
  }
  return response.json()
}

const threadPath = (id: string) => '/threads/' + encodeURIComponent(id)
const cursorParam = (cursor?: string) => cursor ? '?cursor=' + encodeURIComponent(cursor) : ''

export const api = {
  workspace: () => request<{ workspace: string }>('/workspace'),
  threads: (cursor?: string) => request<Page<Thread>>('/threads' + cursorParam(cursor)),
  history: (id: string, cursor?: string) => request<History>(threadPath(id) + cursorParam(cursor)),
  send: (text: string, threadId?: string) => request<{ thread: Thread; live: LiveThread }>('/messages', { text, threadId }),
  interrupt: (id: string) => request(threadPath(id) + '/interrupt', {}),
  rename: (id: string, name: string) => request(threadPath(id) + '/name', { name }),
  decide: (threadId: string, id: string, accept: boolean) => request(threadPath(threadId) + '/approval', { id, accept }),
}
