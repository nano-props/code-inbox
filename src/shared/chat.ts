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

export type ActivityStatus = 'inProgress' | 'completed' | 'failed' | 'declined'

export type ActivityDetails =
  | { type: 'command'; command?: string; cwd?: string; truncated?: true; reads?: { paths: string[]; total: number } }
  | { type: 'files'; changes: FileChange[]; total: number }

export type ActivityItem = { id: string } & (
  { kind: 'summary'; sections: string[] }
  | {
    kind: 'read' | 'list' | 'search' | 'command' | 'files' | 'tool' | 'webSearch' | 'agent'
    status: ActivityStatus
    label?: string
    details?: ActivityDetails
  }
)

export interface PlanStep {
  step: string
  status: 'pending' | 'inProgress' | 'completed'
}

export interface TurnActivity {
  items: ActivityItem[]
  plan?: { explanation?: string; steps: PlanStep[] }
}

export interface Turn {
  id: string
  status: 'inProgress' | 'completed' | 'interrupted' | 'failed'
  startedAt?: number
  messages: Message[]
  activity?: TurnActivity
  error?: string
}

export interface FileChange {
  path: string
  kind: 'add' | 'update' | 'delete'
  movePath?: string
}

export type Approval = {
  id: string
  reason?: string
} & ({
  kind: 'runCommand'
  command?: string
  cwd?: string
} | {
  kind: 'changeFiles'
  grantRoot?: string
  changes?: FileChange[]
})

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

export type WorkspaceOrderEdge = 'first' | 'last'
