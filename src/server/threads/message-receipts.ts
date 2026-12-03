import type { Thread, Turn } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'

export class UnconfirmedMessage extends AppError {
  constructor(
    readonly thread: Thread,
    readonly previousTurnId: string | undefined,
    readonly processGeneration: number,
    readonly discard?: () => Promise<void>,
  ) {
    super('messageDeliveryUnknown', 502)
  }
}

type AcceptedMessage = { thread: Thread; turnId: string }
type Receipt = { pending: Promise<AcceptedMessage>; threadId?: string } | AcceptedMessage | { error: unknown }
const recentReceiptLimit = 256

export function createMessageReceipts(
  onUnconfirmedEvicted: (threadId: string) => void,
  isRunning: (message: AcceptedMessage) => boolean,
) {
  const receipts = new Map<string, Receipt>()
  const recovering = new Map<UnconfirmedMessage, Promise<void>>()
  const keyFor = (workspace: string, id: string) => workspace + '\0' + id

  function settle(key: string, outcome: Receipt) {
    receipts.delete(key)
    receipts.set(key, outcome)
    if (receipts.size <= recentReceiptLimit) return

    let settled = 0
    for (const [oldKey, receipt] of Array.from(receipts).reverse()) {
      if ('pending' in receipt || ('thread' in receipt && isRunning(receipt))) continue
      if (++settled <= recentReceiptLimit) continue
      receipts.delete(oldKey)
      if ('error' in receipt && receipt.error instanceof UnconfirmedMessage) onUnconfirmedEvicted(receipt.error.thread.id)
    }
  }

  async function result(receipt: Receipt) {
    if ('pending' in receipt) return receipt.pending
    if ('error' in receipt) throw receipt.error
    return receipt
  }

  function submit(workspace: string, id: string, dispatch: () => Promise<AcceptedMessage>) {
    const key = keyFor(workspace, id)
    const existing = receipts.get(key)
    if (existing) return result(existing)
    const pending = Promise.resolve().then(dispatch).then(
      (accepted) => {
        settle(key, accepted)
        return accepted
      },
      (error: unknown) => {
        settle(key, { error })
        throw error
      },
    )
    receipts.set(key, { pending })
    return pending
  }

  function unconfirmed(threadId: string) {
    for (const [key, receipt] of receipts) {
      if ('error' in receipt && receipt.error instanceof UnconfirmedMessage && receipt.error.thread.id === threadId) {
        return { key, id: key.slice(key.lastIndexOf('\0') + 1), error: receipt.error }
      }
    }
  }

  return {
    submit,
    async read(workspace: string, id: string) {
      const receipt = receipts.get(keyFor(workspace, id))
      if (!receipt) throw new AppError('messageReceiptMissing', 404)
      if ('pending' in receipt) return { status: 'pending' as const, threadId: receipt.threadId }
      if ('error' in receipt && receipt.error instanceof AppError && receipt.error.code === 'messageDeliveryUnknown'
        && !(receipt.error instanceof UnconfirmedMessage)) {
        throw new AppError('messageReceiptUnverifiable')
      }
      return result(receipt)
    },
    associateThread(workspace: string, id: string, threadId: string) {
      const receipt = receipts.get(keyFor(workspace, id))
      if (receipt && 'pending' in receipt) receipt.threadId = threadId
    },
    hasAcceptedTurn(threadId: string, turnId: string) {
      for (const receipt of receipts.values()) {
        if ('thread' in receipt && receipt.thread.id === threadId && receipt.turnId === turnId) return true
      }
      return false
    },
    isUnconfirmed: (threadId: string) => Boolean(unconfirmed(threadId)),
    confirmTurn(workspace: string, threadId: string, turnId: string, receiptId: string | undefined, processGeneration: number) {
      if (!receiptId) return false
      const key = keyFor(workspace, receiptId)
      const receipt = receipts.get(key)
      if (!receipt || !('error' in receipt) || !(receipt.error instanceof UnconfirmedMessage)) return false
      const attempt = receipt.error
      if (attempt.thread.id !== threadId || attempt.processGeneration !== processGeneration || attempt.previousTurnId === turnId) return false
      receipts.set(key, { thread: attempt.thread, turnId })
      return true
    },
    acceptUnconfirmed(expected: UnconfirmedMessage, turnId: string) {
      const entry = unconfirmed(expected.thread.id)
      if (entry?.error !== expected) return false
      receipts.set(entry.key, { thread: expected.thread, turnId })
      return true
    },
    async recover(
      workspace: string, threadId: string, processGeneration: number,
      findTurn: ((receiptId: string, latestOnly: boolean) => Promise<Turn | null>) | undefined,
      onRecovered: (attempt: UnconfirmedMessage, receiptId: string, turn: Turn) => void,
    ) {
      const entry = unconfirmed(threadId)
      if (!entry || entry.error.thread.cwd !== workspace) return
      const sameProcess = entry.error.processGeneration === processGeneration
      if (sameProcess && !findTurn) return
      const pending = recovering.get(entry.error)
      if (pending) return pending
      const result = (async () => {
        const turn = await findTurn?.(entry.id, sameProcess)
        if (unconfirmed(threadId)?.error !== entry.error) return
        if (turn) {
          receipts.set(entry.key, { thread: entry.error.thread, turnId: turn.id })
          onRecovered(entry.error, entry.id, turn)
        } else if (sameProcess) {
          // The original request can still be accepted by the running agent.
          return
        } else if (turn === null) {
          receipts.set(entry.key, { error: new AppError('messageNotAccepted') })
          await entry.error.discard?.().catch(() => {})
        } else {
          // Keep the original delivery outcome unknown while allowing an independent new send.
          receipts.set(entry.key, { error: new AppError('messageDeliveryUnknown', 502) })
        }
      })()
      recovering.set(entry.error, result)
      try {
        await result
      } finally {
        recovering.delete(entry.error)
      }
    },
    rejectUnconfirmed(expected: UnconfirmedMessage, error: Error) {
      const entry = unconfirmed(expected.thread.id)
      if (entry?.error !== expected) return false
      receipts.set(entry.key, { error })
      return true
    },
    forgetThread(threadId: string) {
      const entry = unconfirmed(threadId)
      if (entry) receipts.set(entry.key, { error: new AppError('messageDeliveryUnknown', 502) })
    },
  }
}
