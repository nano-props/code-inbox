export const inboxPaths = {
  home: '/',
  threads: '/workspaces/:workspaceId/threads',
  draft: '/workspaces/:workspaceId/draft',
  thread: '/workspaces/:workspaceId/threads/:threadId',
  archivedThreads: '/workspaces/:workspaceId/archived-threads',
  archivedThread: '/workspaces/:workspaceId/archived-threads/:threadId',
} as const
