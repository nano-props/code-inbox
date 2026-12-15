import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { readJsonObject } from '#/server/routes/json-body.ts'
import type { createSessionAuth } from '#/server/sessions/session-auth.ts'
import { threadEventStream } from '#/server/threads/thread-event-stream.ts'
import type { ThreadService } from '#/server/threads/thread-service.ts'
import type { openWorkspaces } from '#/server/workspaces/registry.ts'
import { messageAttachmentPath, messageResultHeader, threadEventsPath } from '#/shared/api-routes.ts'
import { attachmentLimitError, maxAttachmentBatchBytes } from '#/shared/attachments.ts'
import type { SendOptions } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'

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

export function threadRoutes(
  threadService: ThreadService,
  registry: Awaited<ReturnType<typeof openWorkspaces>>,
  sessionAuth: ReturnType<typeof createSessionAuth>,
  shutdownSignal: AbortSignal,
) {
  const routes = new Hono()

  function requestWorkspace(c: Context) {
    const id = c.req.query('workspace')
    const selected = id && registry.get(id)
    if (!selected) throw new AppError('workspaceNotFound', 404)
    return selected
  }

  routes.get('/models', async (c) => c.json(await threadService.models(
    requestWorkspace(c).path, c.req.query('provider'), c.req.query('threadId'),
  )))
  routes.get('/threads', async (c) => c.json(await threadService.listThreads(
    requestWorkspace(c).path, c.req.query('cursor'), c.req.query('archived') === '1',
  )))
  routes.get('/threads/:threadId', async (c) => {
    return c.json(await threadService.getThreadHistory(requestWorkspace(c).path, c.req.param('threadId'), c.req.query('cursor')))
  })
  routes.post('/messages', async (c) => {
    c.header(messageResultHeader, 'known')
    const body = await readJsonObject(c)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!body || !text || text.length > 32_000 || (body.threadId !== undefined && typeof body.threadId !== 'string')) {
      throw new AppError('invalidMessage')
    }
    const options = messageOptions(body.model, body.effort, body.approvalPolicy, body.sandbox)
    return c.json(await threadService.sendMessage(requestWorkspace(c).path, body.threadId, text, [], options, messageReceiptId(body.receipt)))
  })
  routes.post(messageAttachmentPath, bodyLimit({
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
    return c.json(await threadService.sendMessage(path, threadId, text.trim(), files, options, messageReceiptId(body.get('receipt') ?? undefined)))
  })
  routes.get('/messages/receipts/:receiptId', async (c) => {
    c.header(messageResultHeader, 'known')
    const id = messageReceiptId(c.req.param('receiptId'))
    if (!id) throw new AppError('invalidMessage')
    return c.json(await threadService.messageReceipt(requestWorkspace(c).path, id))
  })
  routes.post('/threads/:threadId/interrupt', async (c) => {
    const { turnId } = await readJsonObject(c) ?? {}
    if (typeof turnId !== 'string' || !turnId) throw new AppError('invalidMessage')
    await threadService.interruptThread(requestWorkspace(c).path, c.req.param('threadId'), turnId)
    return c.json({ ok: true })
  })
  routes.post('/threads/:threadId/name', async (c) => {
    const body = await readJsonObject(c)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 120) throw new AppError('invalidTitle')
    return c.json(await threadService.renameThread(requestWorkspace(c).path, c.req.param('threadId'), name))
  })
  for (const action of ['archive', 'unarchive', 'delete'] as const) {
    routes.post(`/threads/:threadId/${action}`, async (c) => {
      return c.json(await threadService.changeThread(requestWorkspace(c).path, c.req.param('threadId'), action))
    })
  }
  routes.post('/threads/:threadId/approval', async (c) => {
    const body = await readJsonObject(c)
    if (typeof body?.id !== 'string' || typeof body.optionId !== 'string') {
      throw new AppError('invalidApproval')
    }
    threadService.decideApproval(requestWorkspace(c).path, c.req.param('threadId'), body.id, body.optionId)
    return c.json({ ok: true })
  })
  routes.get(threadEventsPath, (c) => {
    const { id, path } = requestWorkspace(c)
    const signal = AbortSignal.any([c.req.raw.signal, shutdownSignal])
    const stream = threadEventStream(threadService, path, signal, () => sessionAuth.isAuthenticated(c) && Boolean(registry.get(id)))
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' },
    })
  })

  return routes
}
