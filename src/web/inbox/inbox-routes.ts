import type { RouteComponent, RouteLocationNormalizedLoaded, RouteLocationRaw, RouteRecordRaw } from 'vue-router'
import { inboxPaths } from '#/shared/web-routes.ts'

export type ThreadList = 'active' | 'archived'
export type InboxView = ThreadList | 'draft' | { threadId: string; list: ThreadList }

export function inboxRouteRecords(component: RouteComponent): RouteRecordRaw[] {
  return Object.entries(inboxPaths).map(([name, path]) => ({ name, path, component }))
}

export function inboxLocation(workspaceId: string, view: InboxView): RouteLocationRaw {
  if (!workspaceId) return { name: 'home' }
  if (typeof view === 'string') {
    const name = view === 'draft' ? 'draft' : view === 'archived' ? 'archivedThreads' : 'threads'
    return { name, params: { workspaceId } }
  }
  return { name: view.list === 'archived' ? 'archivedThread' : 'thread', params: { workspaceId, threadId: view.threadId } }
}

export function threadListForRoute(route: Pick<RouteLocationNormalizedLoaded, 'name'>): ThreadList {
  return route.name === 'archivedThreads' || route.name === 'archivedThread' ? 'archived' : 'active'
}

export function showsChat(route: Pick<RouteLocationNormalizedLoaded, 'name'>) {
  return route.name === 'draft' || route.name === 'thread' || route.name === 'archivedThread'
}
