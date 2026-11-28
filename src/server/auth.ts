import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

const cookieName = 'codex-inbox-session'
const lifetimeSeconds = 24 * 60 * 60
const tokenPattern = /^(v1\.(\d{1,12})\.[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/

const digest = (value: string) => createHash('sha256').update(value).digest()

export function inboxAuth(password: string) {
  const expectedPassword = digest(password)
  const signingKey = scryptSync(password, 'codex-inbox/auth-cookie/v1', 32)

  function signature(payload: string) {
    return createHmac('sha256', signingKey).update(payload).digest('base64url')
  }

  function verifyCookie(token: string) {
    const match = tokenPattern.exec(token)
    if (!match) return false
    const [, payload, expires, suppliedSignature] = match
    if (Number(expires) * 1000 <= Date.now()) return false
    return timingSafeEqual(Buffer.from(suppliedSignature), Buffer.from(signature(payload)))
  }

  function verify(password: string) {
    return timingSafeEqual(digest(password), expectedPassword)
  }

  function authenticated(c: Context) {
    const token = getCookie(c, cookieName)
    if (token && verifyCookie(token)) return true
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
    const expires = Math.floor(Date.now() / 1000) + lifetimeSeconds
    const nonce = randomBytes(16).toString('base64url')
    const payload = `v1.${expires}.${nonce}`
    const token = `${payload}.${signature(payload)}`
    setCookie(c, cookieName, token, { ...cookieOptions(c), maxAge: lifetimeSeconds })
  }

  function clearCookie(c: Context) {
    deleteCookie(c, cookieName, cookieOptions(c))
  }

  return { authenticated, verify, issue, clearCookie }
}
