import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '#/server/app.ts'
import { openAttachmentStore } from '#/server/attachments.ts'
import { inboxAuth } from '#/server/auth.ts'
import { conversations } from '#/server/conversations.ts'
import { openWorkspaces } from '#/server/workspaces.ts'
import { messageResultHeader } from '#/shared/web-routes.ts'

test('mounted routes share the request guards and keep login and web pages public', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-app-')))
  const shutdown = new AbortController()
  try {
    const registry = await openWorkspaces(join(root, 'data'), root, false)
    const attachments = await openAttachmentStore(join(root, 'uploads'), 1024)
    const chat = conversations({
      listeners: new Set(),
      reply() {},
      async request(method) { throw new Error('Unexpected Codex request: ' + method) },
    }, attachments)
    const webRoot = join(root, 'web')
    await mkdir(join(webRoot, 'assets'), { recursive: true })
    await writeFile(join(webRoot, 'index.html'), '<title>Code Inbox</title>')
    await writeFile(join(webRoot, 'assets', 'hello.txt'), 'hello')
    const app = createApp({
      auth: inboxAuth('test-password'), chat, registry, webRoot,
      buildInfo: { version: '0.0.0', commit: null }, shutdownSignal: shutdown.signal,
    })

    const status = await app.request('/api/auth')
    expect(await status.json()).toEqual({ required: true, signedIn: false })
    expect(status.headers.get('Cache-Control')).toBe('no-store')
    expect((await app.request('/api/auth', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
    const protectedRequest = await app.request('/api/workspaces')
    expect(protectedRequest.status).toBe(401)
    expect(await protectedRequest.json()).toMatchObject({ code: 'signInRequired' })

    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password' }),
    })
    expect(login.status).toBe(200)
    const cookie = login.headers.get('Set-Cookie')?.split(';', 1)[0] ?? ''
    const headers = { Cookie: cookie, 'Content-Type': 'application/json' }
    const catalog = await app.request('/api/workspaces', { headers })
    expect(await catalog.json()).toEqual(registry.catalog())
    const { defaultId } = registry.catalog()
    const download = await app.request(`/api/workspaces/${defaultId}/files/download?path=web/assets/hello.txt`, { headers })
    expect(await download.text()).toBe('hello')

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

    const page = await app.request(`/workspaces/${defaultId}/threads/thread`)
    expect(await page.text()).toBe('<title>Code Inbox</title>')
    expect(page.headers.get('X-Frame-Options')).toBe('DENY')
    const asset = await app.request('/assets/hello.txt')
    expect(await asset.text()).toBe('hello')
    expect(asset.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')

    const events = await app.request('/api/events', { headers })
    expect(events.headers.get('Content-Type')).toBe('text/event-stream')
    shutdown.abort()
    expect(await events.text()).toBe(': connected\n\n')
  } finally {
    shutdown.abort()
    await rm(root, { recursive: true, force: true })
  }
})
