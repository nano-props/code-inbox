import { createRouter, createWebHistory } from 'vue-router'
import { InboxLayout } from '#/web/components/InboxLayout.tsx'
import { inboxRouteRecords } from '#/web/inbox-routes.ts'

export const router = createRouter({
  history: createWebHistory(),
  strict: true,
  sensitive: true,
  routes: inboxRouteRecords(InboxLayout),
})
