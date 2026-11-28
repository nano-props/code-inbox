export interface Thread {
  id: string
  name?: string | null
  preview: string
  cwd: string
  updatedAt: number
}

export type ThreadAction = 'archive' | 'unarchive' | 'delete'

export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  attachments?: string[]
  streaming?: boolean
}

export interface Turn {
  id: string
  status: 'inProgress' | 'completed' | 'interrupted' | 'failed'
  messages: Message[]
  error?: string
}

export interface Approval {
  id: string
  kind: 'runCommand' | 'changeFiles'
  title: string
  reason?: string
  command?: string
}

export interface LiveThread {
  revision: number
  turn?: Turn
  approvals: Approval[]
}

export interface Page<T> {
  data: T[]
  nextCursor: string | null
}

export interface Workspace {
  id: string
  path: string
}

export interface WorkspaceCatalog {
  workspaces: Workspace[]
  defaultId: string | null
}
