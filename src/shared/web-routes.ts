export const inboxPaths = {
  home: '/',
  workspace: '/workspaces/:workspaceId',
  draft: '/workspaces/:workspaceId/new',
  conversation: '/workspaces/:workspaceId/conversations/:threadId',
} as const
export const messageResultHeader = 'X-Inbox-Message-Result'
