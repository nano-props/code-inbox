import { Hono } from 'hono'
import type { inboxAuth } from '#/server/auth.ts'
import { AppError } from '#/shared/errors.ts'

export function authRoutes(auth: ReturnType<typeof inboxAuth>) {
  const routes = new Hono()

  routes.get('/', (c) => c.json({ required: true, signedIn: auth.authenticated(c) }))
  routes.post('/login', async (c) => {
    const input = await c.req.json().catch(() => null)
    if (typeof input?.password !== 'string' || !auth.verify(input.password)) {
      throw new AppError('incorrectPassword', 401)
    }
    auth.issue(c)
    return c.json({ required: true, signedIn: true })
  })
  routes.post('/logout', (c) => {
    auth.clearCookie(c)
    return c.json({ required: true, signedIn: false })
  })

  return routes
}
