import { createRouter, createWebHistory } from 'vue-router'
import { InboxLayout } from './components/InboxLayout.tsx'
import { inboxRouteRecords } from './inbox-routes.ts'

export const router = createRouter({
  history: createWebHistory(),
  strict: true,
  sensitive: true,
  routes: inboxRouteRecords(InboxLayout),
})
