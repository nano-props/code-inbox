import { isAbsolute } from 'node:path'
import { Hono } from 'hono'
import { readJsonObject } from '#/server/routes/json-body.ts'
import { workspaceFileRoutes } from '#/server/routes/workspace-files.ts'
import { workspacePath } from '#/server/workspaces/registry.ts'
import type { openWorkspaces } from '#/server/workspaces/registry.ts'
import { AppError } from '#/shared/errors.ts'

export function workspaceRoutes(registry: Awaited<ReturnType<typeof openWorkspaces>>) {
  const routes = new Hono()

  routes.route('/', workspaceFileRoutes(registry.get))
  routes.get('/', (c) => c.json(registry.catalog()))
  routes.post('/', async (c) => {
    const body = await readJsonObject(c)
    const input = typeof body?.path === 'string' ? body.path.trim() : ''
    if (!input || (!isAbsolute(input) && !input.startsWith('~/'))) {
      throw new AppError('invalidWorkspacePath')
    }
    const path = await workspacePath(input).catch(() => undefined)
    if (!path) throw new AppError('workspaceUnavailable')
    const entry = await registry.add(path)
    return c.json({ ...entry, ...registry.catalog() })
  })
  routes.post('/:workspaceId/close', async (c) => {
    await registry.remove(c.req.param('workspaceId'))
    return c.json(registry.catalog())
  })
  routes.post('/:workspaceId/move', async (c) => {
    const body = await readJsonObject(c)
    const edge = body?.edge
    if (edge !== 'first' && edge !== 'last') throw new AppError('invalidWorkspaceOrder')
    if (!await registry.move(c.req.param('workspaceId'), edge)) throw new AppError('workspaceNotFound', 404)
    return c.json(registry.catalog())
  })

  return routes
}
