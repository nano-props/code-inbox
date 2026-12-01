import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { getMimeType } from 'hono/utils/mime'
import { isBackendId } from '#/shared/backends.ts'
import { inboxPaths } from '#/shared/web-routes.ts'

export function webRoutes(webRoot: string) {
  const routes = new Hono()

  async function readWebFile(name: string) {
    try {
      return await readFile(resolve(webRoot, name))
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
  }

  for (const path of Object.values(inboxPaths)) {
    routes.get(path, async (c) => {
      if (path !== inboxPaths.home && !isBackendId(c.req.param('backend'))) return c.notFound()
      const file = await readWebFile('index.html')
      return file ? c.html(file.toString('utf8')) : c.text('Build the frontend with bun run build:web', 503)
    })
  }
  routes.get('/assets/:name', async (c) => {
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

  return routes
}
