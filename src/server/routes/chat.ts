import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { inboxAuth } from '#/server/auth.ts'
import { conversationEvents } from '#/server/conversation-events.ts'
import type { conversations } from '#/server/conversations.ts'
import type { openWorkspaces } from '#/server/workspaces.ts'
import { attachmentLimitError, maxAttachmentBatchBytes } from '#/shared/attachments.ts'
import type { SendOptions } from '#/shared/chat.ts'
import { AppError } from '#/shared/errors.ts'
import { messageResultHeader } from '#/shared/web-routes.ts'

export const attachmentPath = '/messages/with-attachments'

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

export function chatRoutes(
  chat: ReturnType<typeof conversations>,
  registry: Awaited<ReturnType<typeof openWorkspaces>>,
  auth: ReturnType<typeof inboxAuth>,
  shutdownSignal: AbortSignal,
) {
  const routes = new Hono()

  function requestWorkspace(c: Context) {
    const selected = registry.get(c.req.query('workspace'))
    if (!selected) throw new AppError('workspaceNotFound', 404)
    return selected
  }

  routes.get('/models', async (c) => c.json(await chat.models(requestWorkspace(c).path, c.req.query('provider'))))
  routes.get('/threads', async (c) => c.json(await chat.list(
    requestWorkspace(c).path, c.req.query('cursor'), c.req.query('archived') === '1',
  )))
  routes.get('/threads/:id', async (c) => {
    return c.json(await chat.history(requestWorkspace(c).path, c.req.param('id'), c.req.query('cursor')))
  })
  routes.post('/messages', async (c) => {
    c.header(messageResultHeader, 'known')
    const body = await c.req.json().catch(() => null)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text || text.length > 32_000 || (body.threadId !== undefined && typeof body.threadId !== 'string')) {
      throw new AppError('invalidMessage')
    }
    const options = messageOptions(body.model, body.effort, body.approvalPolicy, body.sandbox)
    return c.json(await chat.send(requestWorkspace(c).path, body.threadId, text, [], options, messageReceiptId(body.receipt)))
  })
  routes.post(attachmentPath, bodyLimit({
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
  routes.get('/messages/receipts/:id', async (c) => {
    c.header(messageResultHeader, 'known')
    const id = messageReceiptId(c.req.param('id'))
    if (!id) throw new AppError('invalidMessage')
    return c.json(await chat.messageReceipt(requestWorkspace(c).path, id))
  })
  routes.post('/threads/:id/interrupt', async (c) => {
    await chat.interrupt(requestWorkspace(c).path, c.req.param('id'))
    return c.json({ ok: true })
  })
  routes.post('/threads/:id/name', async (c) => {
    const body = await c.req.json().catch(() => null)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 120) throw new AppError('invalidTitle')
    return c.json(await chat.rename(requestWorkspace(c).path, c.req.param('id'), name))
  })
  for (const action of ['archive', 'unarchive', 'delete'] as const) {
    routes.post(`/threads/:id/${action}`, async (c) => {
      return c.json(await chat.changeThread(requestWorkspace(c).path, c.req.param('id'), action))
    })
  }
  routes.post('/threads/:id/approval', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (typeof body?.id !== 'string' || typeof body.accept !== 'boolean') {
      throw new AppError('invalidApproval')
    }
    chat.decide(requestWorkspace(c).path, c.req.param('id'), body.id, body.accept)
    return c.json({ ok: true })
  })
  routes.get('/events', (c) => {
    const { id, path } = requestWorkspace(c)
    const signal = AbortSignal.any([c.req.raw.signal, shutdownSignal])
    const stream = conversationEvents(chat, path, signal, () => auth.authenticated(c) && Boolean(registry.get(id)))
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' },
    })
  })

  return routes
}
