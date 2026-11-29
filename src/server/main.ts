import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { getMimeType } from 'hono/utils/mime'
import type { SendOptions, ThreadAction } from '../shared/chat.ts'
import { attachmentLimitError, maxAttachmentBatchBytes } from '../shared/attachments.ts'
import { AppError } from '../shared/errors.ts'
import { conversationRoute, messageResultHeader, workspaceRoute } from '../shared/web-routes.ts'
import { startCodex } from './codex.ts'
import { inboxAuth } from './auth.ts'
import { openAttachmentStore } from './attachments.ts'
import { conversations } from './conversations.ts'
import { openWorkspaces, workspacePath } from './workspaces.ts'

const host = process.env.INBOX_HOST || '127.0.0.1'
const portInput = (process.env.INBOX_PORT || '4310').trim()
const port = Number(portInput)
if (!/^\d+$/.test(portInput) || port < 1 || port > 65535) {
  throw new Error('Port must be an integer from 1 to 65535 (--port or INBOX_PORT)')
}

const configuredPassword = process.env.INBOX_PASSWORD
const password = configuredPassword || randomBytes(24).toString('base64url')
const workspace = await workspacePath(process.env.INBOX_WORKSPACE || process.cwd())
const dataDir = resolve(process.env.INBOX_DATA_DIR || resolve(homedir(), '.code-inbox'))
const attachmentStorageMiB = Number(process.env.INBOX_ATTACHMENT_STORAGE_MIB ?? '1024')
const attachmentStorageBytes = attachmentStorageMiB * 1024 * 1024
const attachmentRoute = '/api/messages/with-attachments'
// Bun mounts an embedded directory under its basename in the compiled executable.
const webRoot = resolve(import.meta.dirname, Bun.embeddedFiles.length ? 'web' : '../../dist/web')
if (!Number.isInteger(attachmentStorageMiB) || attachmentStorageMiB < 1 || !Number.isSafeInteger(attachmentStorageBytes)) {
  throw new Error('Invalid INBOX_ATTACHMENT_STORAGE_MIB')
}

const registry = await openWorkspaces(
  dataDir,
  workspace,
  Boolean(process.env.INBOX_WORKSPACE),
)
const app = new Hono()
const auth = inboxAuth(password)
const attachments = await openAttachmentStore(resolve(dataDir, 'uploads'), attachmentStorageBytes)
const codex = startCodex(workspace)
const chat = conversations(codex, attachments)

function requestWorkspace(c: Context) {
  const selected = registry.get(c.req.query('workspace'))
  if (!selected) throw new AppError('workspaceNotFound', 404)
  return selected
}

function messageOptions(model: unknown, effort: unknown, approvalPolicy: unknown, sandbox: unknown): SendOptions {
  if (model !== undefined && (typeof model !== 'string' || !model.trim())) throw new AppError('invalidModel')
  if (effort !== undefined && (typeof effort !== 'string' || !effort.trim())) throw new AppError('invalidReasoningEffort')
  if (approvalPolicy !== undefined && approvalPolicy !== 'on-request' && approvalPolicy !== 'never') {
    throw new AppError('invalidApprovalPolicy')
  }
  if (sandbox !== undefined && sandbox !== 'danger-full-access') throw new AppError('invalidApprovalPolicy')
  return { model: model?.trim(), effort: effort?.trim(), approvalPolicy, sandbox }
}

function messageReceiptId(value: unknown) {
  if (value === undefined) return
  if (typeof value !== 'string' || !/^[0-9a-f]{32}$/.test(value)) throw new AppError('invalidMessage')
  return value
}
const shutdown = new AbortController()
let server: ReturnType<typeof serve> | undefined

async function readWebFile(name: string) {
  try {
    return await readFile(resolve(webRoot, name))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

async function stop() {
  if (shutdown.signal.aborted) return
  shutdown.abort()
  server?.close()
  if (server instanceof Server) server.closeAllConnections()
  await codex.stop()
}

process.once('SIGINT', () => void stop())
process.once('SIGTERM', () => void stop())

try {
  await codex.initialize()
} catch (error) {
  if (!shutdown.signal.aborted) {
    console.error('Could not start Codex App Server:', error)
    process.exitCode = 1
    await stop()
  }
}

if (!shutdown.signal.aborted) {
  void codex.done.then(() => {
    if (shutdown.signal.aborted) return
    console.error('Codex App Server exited unexpectedly')
    process.exitCode = 1
    void stop()
  })

  app.use('*', async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('X-Frame-Options', 'DENY')
    c.header('Referrer-Policy', 'no-referrer')
  })
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const site = c.req.header('Sec-Fetch-Site')
    if (site === 'cross-site' || site === 'same-site') return c.json({ error: 'Cross-site request' }, 403)
    if (c.req.method !== 'GET') {
      const contentType = c.req.header('Content-Type')?.toLowerCase()
      if (c.req.path === attachmentRoute) {
        if (c.req.header('X-Inbox-Upload') !== '1') return c.json({ error: 'Missing upload request header' }, 403)
        if (!contentType?.startsWith('multipart/form-data;')) return c.json({ error: 'Expected multipart request' }, 415)
      } else if (!contentType?.startsWith('application/json')) {
        return c.json({ error: 'Expected JSON request' }, 415)
      }
    }
    await next()
  })
  const jsonLimit = bodyLimit({ maxSize: 150_000 })
  app.use('/api/*', (c, next) => (c.req.path === attachmentRoute ? next() : jsonLimit(c, next)))
  app.get('/api/auth', (c) => c.json({ required: true, signedIn: auth.authenticated(c) }))
  app.post('/api/auth/login', async (c) => {
    const input = await c.req.json().catch(() => null)
    if (typeof input?.password !== 'string' || !auth.verify(input.password)) {
      throw new AppError('incorrectPassword', 401)
    }
    auth.issue(c)
    return c.json({ required: true, signedIn: true })
  })
  app.post('/api/auth/logout', (c) => {
    auth.clearCookie(c)
    return c.json({ required: true, signedIn: false })
  })
  app.use('/api/*', async (c, next) => {
    if (!auth.authenticated(c)) throw new AppError('signInRequired', 401)
    await next()
  })
  app.onError((error, c) => {
    if (error instanceof AppError) {
      return c.json({ error: error.message, code: error.code }, error.status)
    }
    if (error instanceof HTTPException) return error.getResponse()
    return c.json({ error: error.message }, 502)
  })

  app.get('/api/workspaces', (c) => c.json(registry.catalog()))
  app.post('/api/workspaces', async (c) => {
    const body = await c.req.json().catch(() => null)
    const input = typeof body?.path === 'string' ? body.path.trim() : ''
    if (!input || (!isAbsolute(input) && !input.startsWith('~/'))) {
      throw new AppError('invalidWorkspacePath')
    }
    const path = await workspacePath(input).catch(() => undefined)
    if (!path) throw new AppError('workspaceUnavailable')
    const entry = await registry.add(path)
    return c.json({ ...entry, ...registry.catalog() })
  })
  app.post('/api/workspaces/:id/close', async (c) => {
    await registry.remove(c.req.param('id'))
    return c.json(registry.catalog())
  })
  app.post('/api/workspaces/:id/move', async (c) => {
    const body = await c.req.json().catch(() => null)
    const edge = body?.edge
    if (edge !== 'first' && edge !== 'last') throw new AppError('invalidWorkspaceOrder')
    if (!await registry.move(c.req.param('id'), edge)) throw new AppError('workspaceNotFound', 404)
    return c.json(registry.catalog())
  })
  app.get('/api/models', async (c) => c.json(await chat.models(requestWorkspace(c).path, c.req.query('provider'))))
  app.get('/api/threads', async (c) => c.json(await chat.list(
    requestWorkspace(c).path, c.req.query('cursor'), c.req.query('archived') === '1',
  )))
  app.get('/api/threads/:id', async (c) => {
    return c.json(await chat.history(requestWorkspace(c).path, c.req.param('id'), c.req.query('cursor')))
  })
  app.post('/api/messages', async (c) => {
    c.header(messageResultHeader, 'known')
    const body = await c.req.json().catch(() => null)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text || text.length > 32_000 || (body.threadId !== undefined && typeof body.threadId !== 'string')) {
      throw new AppError('invalidMessage')
    }
    const options = messageOptions(body.model, body.effort, body.approvalPolicy, body.sandbox)
    return c.json(await chat.send(requestWorkspace(c).path, body.threadId, text, [], options, messageReceiptId(body.receipt)))
  })
  app.post(attachmentRoute, bodyLimit({
    maxSize: maxAttachmentBatchBytes + 256 * 1024,
    onError: () => { throw new AppError('attachmentsTooLarge', 413) },
  }), async (c) => {
    c.header(messageResultHeader, 'known')
    const { path } = requestWorkspace(c)
    const body = await c.req.formData().catch(() => null)
    if (!body) throw new AppError('invalidAttachments')
    const files = body.getAll('files')
    if (!files.length || !files.every((file) => file instanceof File)) throw new AppError('invalidAttachments')
    const limit = attachmentLimitError(files)
    if (limit) throw new AppError(limit, 413)

    const text = body.get('text') ?? ''
    const threadId = body.get('threadId') ?? undefined
    if (typeof text !== 'string' || text.trim().length > 32_000 || (threadId !== undefined && typeof threadId !== 'string')) {
      throw new AppError('invalidMessage')
    }
    const options = messageOptions(
      body.get('model') ?? undefined, body.get('effort') ?? undefined, body.get('approvalPolicy') ?? undefined,
      body.get('sandbox') ?? undefined,
    )
    return c.json(await chat.send(path, threadId, text.trim(), files, options, messageReceiptId(body.get('receipt') ?? undefined)))
  })
  app.get('/api/messages/receipts/:id', async (c) => {
    c.header(messageResultHeader, 'known')
    const id = messageReceiptId(c.req.param('id'))
    if (!id) throw new AppError('invalidMessage')
    return c.json(await chat.messageReceipt(requestWorkspace(c).path, id))
  })
  app.post('/api/threads/:id/interrupt', async (c) => {
    await chat.interrupt(requestWorkspace(c).path, c.req.param('id'))
    return c.json({ ok: true })
  })
  app.post('/api/threads/:id/name', async (c) => {
    const body = await c.req.json().catch(() => null)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 120) throw new AppError('invalidTitle')
    await chat.rename(requestWorkspace(c).path, c.req.param('id'), name)
    return c.json({ ok: true })
  })
  for (const action of ['archive', 'unarchive', 'delete'] as const) {
    app.post(`/api/threads/:id/${action}`, async (c) => {
      await chat.changeThread(requestWorkspace(c).path, c.req.param('id'), action)
      return c.json({ ok: true })
    })
  }
  app.post('/api/threads/:id/approval', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (typeof body?.id !== 'string' || typeof body.accept !== 'boolean') {
      throw new AppError('invalidApproval')
    }
    chat.decide(requestWorkspace(c).path, c.req.param('id'), body.id, body.accept)
    return c.json({ ok: true })
  })
  app.get('/api/events', (c) => {
    const { id, path } = requestWorkspace(c)
    const signal = AbortSignal.any([c.req.raw.signal, shutdown.signal])
    const encoder = new TextEncoder()
    const dirty = new Map<string, number>()
    const changedThreads = new Map<string, ThreadAction>()
    let cleanup = () => {}
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const mark = (threadId: string, revision: number) => {
          if (chat.workspaceFor(threadId) === path) dirty.set(threadId, revision)
        }
        const markChanged = (threadId: string, action: ThreadAction) => {
          dirty.delete(threadId)
          changedThreads.set(threadId, action)
        }
        const write = (text: string) => controller.enqueue(encoder.encode(text))
        const timer = setInterval(() => {
          if ((controller.desiredSize ?? 0) <= 0) return
          for (const [threadId, revision] of dirty) {
            const live = chat.live(threadId)
            // A completed snapshot can be evicted before its notification is flushed.
            write(`data: ${JSON.stringify({ threadId, live: { ...live, revision: Math.max(live.revision, revision) } })}\n\n`)
          }
          dirty.clear()
          for (const [threadId, action] of changedThreads) {
            write(`event: threadChanged\ndata: ${JSON.stringify({ threadId, action })}\n\n`)
          }
          changedThreads.clear()
        }, 80)
        const ping = setInterval(() => {
          if (!auth.authenticated(c) || !registry.get(id)) return abort()
          if ((controller.desiredSize ?? 0) > 0) write(': keepalive\n\n')
        }, 15_000)
        const abort = () => {
          cleanup()
          controller.close()
        }
        cleanup = () => {
          clearInterval(timer)
          clearInterval(ping)
          chat.subscribers.delete(mark)
          chat.threadChanges.delete(markChanged)
          signal.removeEventListener('abort', abort)
        }
        chat.subscribers.add(mark)
        chat.threadChanges.add(markChanged)
        write(': connected\n\n')
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      },
      cancel() { cleanup() },
    })
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' },
    })
  })
  for (const path of ['/', workspaceRoute, conversationRoute]) {
    app.get(path, async (c) => {
      const file = await readWebFile('index.html')
      return file ? c.html(file.toString('utf8')) : c.text('Build the frontend with bun run build:web', 503)
    })
  }
  app.get('/assets/:name', async (c) => {
    const name = c.req.param('name')
    if (!/^[\w.-]+$/.test(name) || name === '.' || name === '..') return c.notFound()
    const file = await readWebFile('assets/' + name)
    if (!file) return c.notFound()
    return new Response(file, {
      headers: {
        'Content-Type': getMimeType(name) ?? 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    })
  })

  server = serve({ hostname: host, port, fetch: app.fetch }, () => {
    console.log(`code-inbox listening on http://${host}:${port} · ${workspace}`)
    if (!configuredPassword) console.log(`Generated login password: ${password}`)
  })
  server.once('error', (error) => {
    console.error(error)
    process.exitCode = 1
    void stop()
  })
}
