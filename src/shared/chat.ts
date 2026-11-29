export interface Thread {
  id: string
  name?: string | null
  preview: string
  cwd: string
  updatedAt: number
  model?: string
  modelProvider?: string
  reasoningEffort?: string
}

export interface GenerationOptions {
  model?: string
  effort?: string
}

export type ApprovalPolicy = 'on-request' | 'never'
export type ApprovalMode = ApprovalPolicy | 'full-access'

export interface SendOptions extends GenerationOptions {
  approvalPolicy?: ApprovalPolicy
  sandbox?: 'danger-full-access'
}

export interface ModelOption {
  model: string
  displayName: string
  reasoningEfforts: string[]
  defaultReasoningEffort?: string
}

export interface ModelCatalog {
  models: ModelOption[]
  defaultModel: string | null
  defaultReasoningEffort: string | null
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
  turnReceiptId?: string
  approvals: Approval[]
}

export type ThreadMutation = { threadId: string; revision: number } & (
  | { type: 'threadRenamed'; name: string }
  | { type: 'threadPlacementChanged'; action: ThreadAction }
)

export type WorkspaceEvent =
  | { type: 'live'; threadId: string; live: LiveThread }
  | { type: 'threadListInvalidated' }
  | ThreadMutation

export interface Page<T> {
  data: T[]
  nextCursor: string | null
}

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
