export const inboxPaths = {
  home: '/',
  workspace: '/workspaces/:workspaceId',
  draft: '/workspaces/:workspaceId/new',
  thread: '/workspaces/:workspaceId/threads/:threadId',
  archive: '/workspaces/:workspaceId/archive',
  archivedThread: '/workspaces/:workspaceId/archive/threads/:threadId',
} as const
export const messageResultHeader = 'X-Inbox-Message-Result'
