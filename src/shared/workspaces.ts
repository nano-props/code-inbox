export interface Workspace {
  id: string
  path: string
  displayPath?: string
}

export interface WorkspaceCatalog {
  workspaces: Workspace[]
  defaultId: string | null
}

export type WorkspaceOrderEdge = 'first' | 'last'
