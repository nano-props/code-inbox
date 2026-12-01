import type { BackendId } from '#/shared/backends.ts'

export interface Thread {
  backend: BackendId
  id: string
  name?: string | null
  preview: string
  cwd: string
  updatedAt: number
  model?: string
  modelProvider?: string
  reasoningEffort?: string
  canOpen?: false
}

export interface GenerationOptions {
  model?: string
  effort?: string
}

type ApprovalPolicy = 'on-request' | 'never'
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

export type TurnStopReason = 'refusal' | 'max_tokens' | 'max_turn_requests'

export interface Turn {
  id: string
  status: 'inProgress' | 'completed' | 'interrupted' | 'failed' | 'recorded'
  startedAt?: number
  messages: Message[]
  activity?: TurnActivity
  error?: string
  stopReason?: TurnStopReason
}

export interface FileChange {
  path: string
  kind: 'add' | 'update' | 'delete'
  movePath?: string
}

export interface ApprovalOption {
  id: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
  label?: string
}

export type Approval = {
  id: string
  reason?: string
  options: readonly ApprovalOption[]
} & ({
  kind: 'runCommand'
  command?: string
  cwd?: string
} | {
  kind: 'changeFiles'
  grantRoot?: string
  changes?: FileChange[]
} | {
  kind: 'useTool'
})

export interface LiveThread {
  revision: number
  turn?: Turn
  turnIsTransient?: true
  turnReceiptId?: string
  pendingTurn?: { id: string; receiptId?: string }
  approvals: Approval[]
}

export function hasFinishedTransientTurn(state: LiveThread) {
  return state.turnIsTransient === true && state.turn !== undefined && state.turn.status !== 'inProgress'
}

export interface ThreadHistory {
  thread: Thread
  archived: boolean
  turns: Turn[]
  nextCursor: string | null
  live: LiveThread
}

export interface MessageResult {
  thread: Thread
  turnId: string
  live: LiveThread
}

export type ThreadMutation = { threadId: string; revision: number } & (
  | { type: 'threadRenamed'; name: string | null }
  | { type: 'threadPlacementChanged'; action: ThreadAction }
)

export type ThreadEvent =
  | { type: 'live'; threadId: string; live: LiveThread }
  | { type: 'threadListInvalidated' }
  | ThreadMutation

export interface ThreadListPage extends Page<Thread> {
  canDelete?: boolean
  canList?: false
}

export interface Page<T> {
  data: T[]
  nextCursor: string | null
}
