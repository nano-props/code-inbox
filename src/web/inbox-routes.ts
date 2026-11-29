import type { LocationQuery, RouteComponent, RouteLocationNormalizedLoaded, RouteLocationRaw, RouteRecordRaw } from 'vue-router'
import { inboxPaths } from '../shared/web-routes.ts'

export type InboxView = 'workspace' | 'draft' | { threadId: string }

export function inboxRouteRecords(component: RouteComponent): RouteRecordRaw[] {
  return Object.entries(inboxPaths).map(([name, path]) => ({ name, path, component }))
}

export function inboxLocation(workspaceId: string, view: InboxView, query: LocationQuery): RouteLocationRaw {
  if (!workspaceId) return { name: 'home', query }
  if (typeof view === 'string') return { name: view, params: { workspaceId }, query }
  return { name: 'conversation', params: { workspaceId, threadId: view.threadId }, query }
}

export function showsChat(route: Pick<RouteLocationNormalizedLoaded, 'name'>) {
  return route.name === 'draft' || route.name === 'conversation'
}
