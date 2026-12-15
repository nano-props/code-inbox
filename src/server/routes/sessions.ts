import { Hono } from 'hono'
import { readJsonObject } from '#/server/routes/json-body.ts'
import type { createSessionAuth } from '#/server/sessions/session-auth.ts'
import { AppError } from '#/shared/errors.ts'
import type { SessionStatus } from '#/shared/sessions.ts'

export function sessionRoutes(sessionAuth: ReturnType<typeof createSessionAuth>) {
  const routes = new Hono()

  routes.get('/', (c) => c.json<SessionStatus>({ signedIn: sessionAuth.isAuthenticated(c) }))
  routes.post('/login', async (c) => {
    const input = await readJsonObject(c)
    if (typeof input?.password !== 'string' || !sessionAuth.verifyPassword(input.password)) {
      throw new AppError('incorrectPassword', 401)
    }
    sessionAuth.issueCookie(c)
    return c.json<SessionStatus>({ signedIn: true })
  })
  routes.post('/logout', (c) => {
    sessionAuth.clearCookie(c)
    return c.json<SessionStatus>({ signedIn: false })
  })

  return routes
}
