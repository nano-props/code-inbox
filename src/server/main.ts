import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { basicAuth } from 'hono/basic-auth'
import { bodyLimit } from 'hono/body-limit'
import { getMimeType } from 'hono/utils/mime'
import { startCodex } from './codex.ts'
import { conversations } from './conversations.ts'

const host = process.env.INBOX_HOST || '127.0.0.1'
const port = Number(process.env.INBOX_PORT || '4310')
const password = process.env.INBOX_PASSWORD
const localhost = new Set(['127.0.0.1', '::1', 'localhost', '[::1]'])
const workspace = await realpath(process.env.INBOX_WORKSPACE || process.cwd())
// Bun mounts an embedded directory under its basename in the compiled executable.
const webRoot = resolve(import.meta.dirname, Bun.embeddedFiles.length ? 'web' : '../../dist/web')
if (!(await stat(workspace)).isDirectory()) throw new Error('INBOX_WORKSPACE must be a directory')
if (!localhost.has(host) && !password) throw new Error('Set INBOX_PASSWORD to listen on a network interface')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid INBOX_PORT')

const app = new Hono()
const codex = startCodex(workspace)
const chat = conversations(codex, workspace)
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
    if (!password && !localhost.has(new URL(c.req.url).hostname)) return c.text('Invalid host', 403)
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('X-Frame-Options', 'DENY')
    c.header('Referrer-Policy', 'no-referrer')
  })
  if (password) {
    app.use('*', basicAuth({ username: process.env.INBOX_USERNAME || 'inbox', password }))
  }

  app.use('/api/*', async (c, next) => {
    if (c.req.header('Sec-Fetch-Site') === 'cross-site') return c.json({ error: 'Cross-site request' }, 403)
    if (c.req.method !== 'GET' && !c.req.header('Content-Type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected JSON request' }, 415)
    }
    await next()
    c.header('Cache-Control', 'no-store')
  })
  app.use('/api/*', bodyLimit({ maxSize: 150_000 }))
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse()
    return c.json({ error: error.message }, 502)
  })

  app.get('/api/workspace', (c) => c.json({ workspace }))
  app.get('/api/threads', async (c) => c.json(await chat.list(c.req.query('cursor'))))
  app.get('/api/threads/:id', async (c) => c.json(await chat.history(c.req.param('id'), c.req.query('cursor'))))
  app.post('/api/messages', async (c) => {
    const body = await c.req.json().catch(() => null)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text || text.length > 32_000 || (body.threadId !== undefined && typeof body.threadId !== 'string')) {
      return c.json({ error: 'Enter a message of up to 32,000 characters' }, 400)
    }
    return c.json(await chat.send(body.threadId, text))
  })
  app.post('/api/threads/:id/interrupt', async (c) => {
    await chat.interrupt(c.req.param('id'))
    return c.json({ ok: true })
  })
  app.post('/api/threads/:id/name', async (c) => {
    const body = await c.req.json().catch(() => null)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 120) return c.json({ error: 'Enter a title of up to 120 characters' }, 400)
    await chat.rename(c.req.param('id'), name)
    return c.json({ ok: true })
  })
  app.post('/api/threads/:id/approval', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (typeof body?.id !== 'string' || typeof body.accept !== 'boolean') {
      return c.json({ error: 'Invalid approval decision' }, 400)
    }
    chat.decide(c.req.param('id'), body.id, body.accept)
    return c.json({ ok: true })
  })
  app.get('/api/events', (c) => {
    const signal = AbortSignal.any([c.req.raw.signal, shutdown.signal])
    const encoder = new TextEncoder()
    const dirty = new Set<string>()
    let cleanup = () => {}
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const mark = (threadId: string) => dirty.add(threadId)
        const write = (text: string) => controller.enqueue(encoder.encode(text))
        const timer = setInterval(() => {
          if ((controller.desiredSize ?? 0) <= 0) return
          for (const threadId of dirty) {
            write(`data: ${JSON.stringify({ threadId, live: chat.live(threadId) })}\n\n`)
          }
          dirty.clear()
        }, 80)
        const ping = setInterval(() => {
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
          signal.removeEventListener('abort', abort)
        }
        chat.subscribers.add(mark)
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
  app.get('/', async (c) => {
    const file = await readWebFile('index.html')
    return file ? c.html(file.toString('utf8')) : c.text('Build the frontend with bun run build:web', 503)
  })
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
    console.log(`codex-inbox listening on http://${host}:${port} · ${workspace}`)
  })
  server.once('error', (error) => {
    console.error(error)
    process.exitCode = 1
    void stop()
  })
}
