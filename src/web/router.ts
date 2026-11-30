import { createRouter, createWebHistory } from 'vue-router'
import { InboxPage } from '#/web/inbox/InboxPage.tsx'
import { inboxRouteRecords } from '#/web/inbox/inbox-routes.ts'

export const router = createRouter({
  history: createWebHistory(),
  strict: true,
  sensitive: true,
  routes: inboxRouteRecords(InboxPage),
})
