import type { ActivityItem, Approval, FileChange, Message, ModelCatalog, Page, SendOptions, Thread, ThreadAction, Turn, TurnActivity } from '#/shared/threads.ts'
import type { MessageContent } from '#/server/threads/message-attachments.ts'

type BackendThreadEvent = { threadId: string } & (
  | { type: 'placementChanged'; action: ThreadAction }
  | { type: 'turnStarted' | 'turnCompleted'; turn: TurnSnapshot }
  | { type: 'itemStarted' | 'itemCompleted'; itemId: string; turnId?: string; activity?: ActivityItem; message?: Message; changes?: FileChange[] }
  | { type: 'summaryDelta'; turnId: string; itemId: string; index: number; delta: string }
  | { type: 'planUpdated'; turnId: string; readPlan: () => NonNullable<TurnActivity['plan']> }
  | { type: 'messageDelta'; turnId: string; message: Message }
  | { type: 'approvalRequested'; itemId: string; approval: Approval; respond: (accept: boolean) => void }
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
  // The service reads the snapshot when applying the turn to live state.
  read(): Turn
}

// Resolves when the turn is accepted. Completion arrives through the event listener.
export type StartTurn = (message: MessageContent, onLateRejection: (error: Error) => void) => Promise<TurnSnapshot>

interface ThreadSession {
  thread: Thread
  // Finish any setup before the service starts tracking uncertain delivery.
  prepareTurn(): StartTurn | Promise<StartTurn>
}

export interface ThreadBackend {
  // Only managed threads receive events. The backend handles other permission requests itself.
  listen(isManaged: (threadId: string) => boolean, listener: (event: BackendThreadEvent) => void): void
  models(workspace: string, provider?: string): Promise<ModelCatalog>
  listThreads(workspace: string, cursor: string | undefined, archived: boolean): Promise<Page<Thread>>
  readThread(workspace: string, threadId: string): Promise<Thread>
  readHistory(workspace: string, threadId: string, cursor?: string): Promise<Page<Turn> & { archived: boolean }>
  openThread(workspace: string, options: SendOptions, existing?: Thread): Promise<ThreadSession>
  interruptTurn(threadId: string, turnId: string): Promise<void>
  renameThread(threadId: string, name: string): Promise<void>
  changeThread(threadId: string, action: ThreadAction): Promise<void>
}
