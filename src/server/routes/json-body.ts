import type { Context } from 'hono'

export async function readJsonObject(c: Context): Promise<Record<string, unknown> | undefined> {
  const body = await c.req.json().catch(() => null)
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    return body as Record<string, unknown>
  }
}
