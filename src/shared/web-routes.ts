export const inboxPaths = {
  home: '/',
  workspace: '/workspaces/:workspaceId',
  draft: '/workspaces/:workspaceId/new',
  thread: '/workspaces/:workspaceId/threads/:threadId',
} as const
export const messageResultHeader = 'X-Inbox-Message-Result'
