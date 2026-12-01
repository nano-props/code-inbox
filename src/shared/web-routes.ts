export const inboxPaths = {
  home: '/',
  threads: '/workspaces/:workspaceId/agents/:backend/threads',
  draft: '/workspaces/:workspaceId/agents/:backend/draft',
  thread: '/workspaces/:workspaceId/agents/:backend/threads/:threadId',
  archivedThreads: '/workspaces/:workspaceId/agents/:backend/archived-threads',
  archivedThread: '/workspaces/:workspaceId/agents/:backend/archived-threads/:threadId',
} as const
