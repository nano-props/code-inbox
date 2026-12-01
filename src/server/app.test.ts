import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '#/server/app.ts'
import { openAttachmentStore } from '#/server/threads/message-attachments.ts'
import { createSessionAuth } from '#/server/sessions/session-auth.ts'
import { createCodexBackend } from '#/server/threads/codex-backend.ts'
import { createThreadService } from '#/server/threads/thread-service.ts'
import { openWorkspaces } from '#/server/workspaces/registry.ts'
import { messageResultHeader } from '#/shared/api-routes.ts'

test('mounted routes share the request guards and keep login and web pages public', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-app-')))
  const shutdown = new AbortController()
  try {
    const registry = await openWorkspaces(join(root, 'data'), root, false)
    const attachments = await openAttachmentStore(join(root, 'uploads'), 1024)
    const thread = { id: 'thread', cwd: root, preview: '', updatedAt: 0 }
    const backend = createCodexBackend({
      listeners: new Set(),
      reply() {},
      async request<T>(method: string, params: object) {
        if (method === 'thread/list') {
          return { data: 'archived' in params && params.archived ? [] : [thread], nextCursor: null } as T
        }
        if (method === 'thread/read') return { thread } as T
        if (method === 'thread/turns/list') return { data: [], nextCursor: null } as T
        throw new Error('Unexpected Codex request: ' + method)
      },
    }, attachments.directory)
    const threadService = createThreadService(backend, attachments)
    const webRoot = join(root, 'web')
    await mkdir(join(webRoot, 'assets'), { recursive: true })
    await writeFile(join(webRoot, 'index.html'), '<title>Code Inbox</title>')
    await writeFile(join(webRoot, 'assets', 'hello.txt'), 'hello')
    const app = createApp({
      sessionAuth: createSessionAuth('test-password'), threadService, registry, webRoot,
      buildInfo: { version: '0.0.0', commit: null }, shutdownSignal: shutdown.signal,
    })

    const status = await app.request('/api/session')
    expect(await status.json()).toEqual({ signedIn: false })
    expect(status.headers.get('Cache-Control')).toBe('no-store')
    expect((await app.request('/api/session', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
    const protectedRequest = await app.request('/api/workspaces')
    expect(protectedRequest.status).toBe(401)
    expect(await protectedRequest.json()).toMatchObject({ code: 'signInRequired' })

    const login = await app.request('/api/session/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password' }),
    })
    expect(login.status).toBe(200)
    expect(await login.json()).toEqual({ signedIn: true })
    const cookie = login.headers.get('Set-Cookie')?.split(';', 1)[0] ?? ''
    const headers = { Cookie: cookie, 'Content-Type': 'application/json' }
    const session = await app.request('/api/session', { headers })
    expect(await session.json()).toEqual({ signedIn: true })
    const catalog = await app.request('/api/workspaces', { headers })
    expect(await catalog.json()).toEqual(registry.catalog())
    const { defaultId } = registry.catalog()
    const download = await app.request(`/api/workspaces/${defaultId}/files/download?path=web/assets/hello.txt`, { headers })
    expect(await download.text()).toBe('hello')
    const threads = await app.request('/api/threads', { headers })
    expect(await threads.json()).toEqual({ data: [thread], nextCursor: null })
    const history = await app.request('/api/threads/thread', { headers })
    expect(await history.json()).toEqual({
      thread, archived: false, turns: [], nextCursor: null, live: { revision: 0, approvals: [] },
    })

    const largeText = 'x'.repeat(150_001)
    const json = await app.request('/api/messages', { method: 'POST', headers, body: JSON.stringify({ text: largeText }) })
    expect(json.status).toBe(413)

    const uploadPath = '/api/messages/with-attachments'
    const form = new FormData()
    form.set('text', largeText)
    expect((await app.request(uploadPath, { method: 'POST', headers: { Cookie: cookie }, body: form })).status).toBe(403)
    const upload = await app.request(uploadPath, {
      method: 'POST', headers: { Cookie: cookie, 'X-Inbox-Upload': '1' }, body: form,
    })
    expect(upload.status).toBe(400)
    expect(upload.headers.get(messageResultHeader)).toBe('known')
    expect(await upload.json()).toMatchObject({ code: 'invalidAttachments' })

    const workspacePage = `/workspaces/${defaultId}`
    for (const path of ['threads', 'threads/thread', 'draft', 'archived-threads', 'archived-threads/thread']) {
      const page = await app.request(workspacePage + '/' + path)
      expect(await page.text()).toBe('<title>Code Inbox</title>')
      expect(page.headers.get('X-Frame-Options')).toBe('DENY')
    }
    for (const path of ['', '/new', '/archive', '/archive/threads/thread']) {
      expect((await app.request(workspacePage + path)).status).toBe(404)
    }
    const asset = await app.request('/assets/hello.txt')
    expect(await asset.text()).toBe('hello')
    expect(asset.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')

    const logout = await app.request('/api/session/logout', { method: 'POST', headers, body: '{}' })
    expect(await logout.json()).toEqual({ signedIn: false })
    expect(logout.headers.get('Set-Cookie')).toContain('Max-Age=0')

    const events = await app.request('/api/thread-events', { headers })
    expect(events.headers.get('Content-Type')).toBe('text/event-stream')
    shutdown.abort()
    expect(await events.text()).toBe(': connected\n\n')
  } finally {
    shutdown.abort()
    await rm(root, { recursive: true, force: true })
  }
})
