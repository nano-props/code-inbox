import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

const cookieName = 'codex-inbox-session'
const lifetimeSeconds = 24 * 60 * 60
const maxSessions = 256

const digest = (value: string) => createHash('sha256').update(value).digest()

export function inboxAuth(password: string) {
  const expectedPassword = digest(password)
  const sessions = new Map<string, number>()

  function verify(password: string) {
    return timingSafeEqual(digest(password), expectedPassword)
  }

  function authenticated(c: Context) {
    const id = getCookie(c, cookieName)
    if (id) {
      const expires = sessions.get(id)
      if (expires && expires > Date.now()) return true
      sessions.delete(id)
    }
    const authorization = c.req.header('Authorization') || ''
    const bearer = /^Bearer (\S+)$/i.exec(authorization)
    if (bearer) return verify(bearer[1])
    const basic = /^Basic (\S+)$/i.exec(authorization)
    if (!basic) return false
    const decoded = Buffer.from(basic[1], 'base64').toString('utf8')
    const separator = decoded.indexOf(':')
    return separator >= 0 && verify(decoded.slice(separator + 1))
  }

  function cookieOptions(c: Context) {
    return {
      path: '/',
      httpOnly: true,
      sameSite: 'Strict' as const,
      secure: new URL(c.req.url).protocol === 'https:' || c.req.header('X-Forwarded-Proto') === 'https',
    }
  }

  function issue(c: Context) {
    const previous = getCookie(c, cookieName)
    if (previous) sessions.delete(previous)
    const now = Date.now()
    for (const [id, expires] of sessions) {
      if (expires <= now || sessions.size >= maxSessions) sessions.delete(id)
    }
    const id = randomBytes(32).toString('base64url')
    sessions.set(id, now + lifetimeSeconds * 1000)
    setCookie(c, cookieName, id, { ...cookieOptions(c), maxAge: lifetimeSeconds })
  }

  function revoke(c: Context) {
    const id = getCookie(c, cookieName)
    if (id) sessions.delete(id)
    deleteCookie(c, cookieName, cookieOptions(c))
  }

  return { authenticated, verify, issue, revoke }
}
