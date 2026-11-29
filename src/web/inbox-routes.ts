import type { RouteComponent, RouteLocationNormalizedLoaded, RouteLocationRaw, RouteRecordRaw } from 'vue-router'
import { inboxPaths } from '../shared/web-routes.ts'

export type InboxList = 'workspace' | 'archive'
export type InboxView = InboxList | 'draft' | { threadId: string; list: InboxList }

export function inboxRouteRecords(component: RouteComponent): RouteRecordRaw[] {
  return Object.entries(inboxPaths).map(([name, path]) => ({ name, path, component }))
}

export function inboxLocation(workspaceId: string, view: InboxView): RouteLocationRaw {
  if (!workspaceId) return { name: 'home' }
  if (typeof view === 'string') return { name: view, params: { workspaceId } }
  return { name: view.list === 'archive' ? 'archivedThread' : 'thread', params: { workspaceId, threadId: view.threadId } }
}

export function inboxList(route: Pick<RouteLocationNormalizedLoaded, 'name'>): InboxList {
  return route.name === 'archive' || route.name === 'archivedThread' ? 'archive' : 'workspace'
}

export function showsChat(route: Pick<RouteLocationNormalizedLoaded, 'name'>) {
  return route.name === 'draft' || route.name === 'thread' || route.name === 'archivedThread'
}
