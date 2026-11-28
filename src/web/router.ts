import { createRouter, createWebHistory } from 'vue-router'
import { conversationRoute, workspaceRoute } from '../shared/web-routes.ts'
import { InboxLayout } from './components/InboxLayout.tsx'

export const router = createRouter({
  history: createWebHistory(),
  strict: true,
  sensitive: true,
  routes: [
    { path: '/', name: 'home', component: InboxLayout },
    { path: workspaceRoute, name: 'workspace', component: InboxLayout },
    { path: conversationRoute, name: 'conversation', component: InboxLayout },
  ],
})
