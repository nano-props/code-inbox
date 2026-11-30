import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import type { createSessionAuth } from '#/server/sessions/session-auth.ts'
import type { createThreadService } from '#/server/threads/thread-service.ts'
import { sessionRoutes } from '#/server/routes/sessions.ts'
import { threadRoutes } from '#/server/routes/threads.ts'
import { webRoutes } from '#/server/routes/web.ts'
import { workspaceRoutes } from '#/server/routes/workspaces.ts'
import type { openWorkspaces } from '#/server/workspaces/registry.ts'
import { messageAttachmentPath, sessionPath } from '#/shared/api-routes.ts'
import type { BuildInfo } from '#/shared/build-info.ts'
import { AppError } from '#/shared/errors.ts'

interface AppOptions {
  sessionAuth: ReturnType<typeof createSessionAuth>
  threadService: ReturnType<typeof createThreadService>
  registry: Awaited<ReturnType<typeof openWorkspaces>>
  buildInfo: BuildInfo
  webRoot: string
  shutdownSignal: AbortSignal
}

const attachmentRoute = '/api' + messageAttachmentPath

export function createApp({ sessionAuth, threadService, registry, buildInfo, webRoot, shutdownSignal }: AppOptions) {
  const app = new Hono()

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

  // Session endpoints share the API request guards and can be called before signing in.
  app.route('/api' + sessionPath, sessionRoutes(sessionAuth))
  app.use('/api/*', async (c, next) => {
    if (!sessionAuth.isAuthenticated(c)) throw new AppError('signInRequired', 401)
    await next()
  })
  app.onError((error, c) => {
    if (error instanceof AppError) {
      return c.json({ error: error.message, code: error.code }, error.status)
    }
    if (error instanceof HTTPException) return error.getResponse()
    return c.json({ error: error.message }, 502)
  })

  app.get('/api/version', (c) => c.json(buildInfo))
  app.route('/api/workspaces', workspaceRoutes(registry))
  app.route('/api', threadRoutes(threadService, registry, sessionAuth, shutdownSignal))
  app.route('/', webRoutes(webRoot))

  return app
}
