import type { ActivityItem, Approval, FileChange, Message, ModelCatalog, Page, ThreadHistory, ThreadListPage, SendOptions, Thread, ThreadAction, Turn, TurnActivity } from '#/shared/threads.ts'
import type { MessageContent } from '#/server/threads/message-attachments.ts'

export const threadHistoryPageSize = 10

export type BackendThreadEvent = { threadId: string } & (
  | { type: 'placementChanged'; action: ThreadAction }
  | { type: 'turnDispatched'; turnId: string; receiptId?: string }
  | { type: 'turnWithdrawn'; turnId: string }
  | { type: 'turnStarted' | 'turnUpdated' | 'turnCompleted'; turn: TurnSnapshot }
  | { type: 'threadRenamed'; name: string | null }
  | { type: 'itemStarted' | 'itemCompleted'; itemId: string; turnId?: string; activity?: ActivityItem; message?: Message; changes?: FileChange[] }
  | { type: 'summaryDelta'; turnId: string; itemId: string; index: number; delta: string }
  | { type: 'planUpdated'; turnId: string; readPlan: () => NonNullable<TurnActivity['plan']> }
  | { type: 'messageDelta'; turnId: string; message: Message }
  | { type: 'approvalRequested'; itemId: string; approval: Approval; respond: (optionId: string) => void }
  | { type: 'approvalResolved'; approvalId: string }
)

// A definite rejection can release attachments. A transport failure may still be followed by turn events.
export class TurnStartRejected extends Error {
  constructor(readonly error: Error) {
    super(error.message, { cause: error })
  }
}

export interface TurnSnapshot {
  readonly id: string
  readonly receiptId?: string
  readonly transient?: true
  // The service reads the snapshot when applying the turn to live state.
  read(): Turn
}

// Resolves when the turn is accepted. Completion arrives through the event listener.
export type StartTurn = (
  message: MessageContent, onLateResponse: (response: { turn: TurnSnapshot } | { error: Error }) => void, receiptId?: string,
) => Promise<TurnSnapshot>

interface ThreadSession {
  thread: Thread
  discardUnstarted?(): Promise<void>
  // Finish any setup before the service starts tracking uncertain delivery.
  prepareTurn(): StartTurn | Promise<StartTurn>
}

export interface ThreadBackend {
  // Only managed threads receive events. The backend handles other permission requests itself.
  listen(isManaged: (threadId: string) => boolean, listener: (event: BackendThreadEvent) => void, onDisconnect: () => void): void
  models(workspace: string, provider?: string, threadId?: string): Promise<ModelCatalog>
  listThreads(workspace: string, cursor: string | undefined, archived: boolean): Promise<ThreadListPage>
  readThread(workspace: string, threadId: string, options?: { preferCached?: boolean }): Promise<Thread>
  findTurnByReceipt?(threadId: string, receiptId: string, options: { latestOnly: boolean }): Promise<Turn | null>
  readHistory(workspace: string, threadId: string, cursor?: string): Promise<Page<Turn> & Pick<ThreadHistory, 'archived' | 'replays'>>
  openThread(workspace: string, options: SendOptions, existing?: Thread): Promise<ThreadSession>
  interruptTurn(threadId: string, turnId: string, isCurrent: () => boolean): Promise<void>
  renameThread(threadId: string, name: string): Promise<void>
  changeThread(threadId: string, action: ThreadAction): Promise<void>
}
