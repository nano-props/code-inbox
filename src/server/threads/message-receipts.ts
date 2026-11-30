import type { Thread } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'

export class UnconfirmedMessage extends AppError {
  constructor(readonly thread: Thread, readonly previousTurnId?: string) {
    super('messageDeliveryUnknown', 502)
  }
}

type AcceptedMessage = { thread: Thread; turnId: string }
type Receipt = { pending: Promise<AcceptedMessage> } | AcceptedMessage | { error: unknown }
const recentReceiptLimit = 256

export function createMessageReceipts(onUnconfirmedEvicted: (threadId: string) => void) {
  const receipts = new Map<string, Receipt>()
  const keyFor = (workspace: string, id: string) => workspace + '\0' + id

  function settle(key: string, outcome: Receipt) {
    receipts.delete(key)
    receipts.set(key, outcome)
    if (receipts.size <= recentReceiptLimit) return

    let settled = 0
    for (const [oldKey, receipt] of Array.from(receipts).reverse()) {
      if ('pending' in receipt) continue
      if (++settled <= recentReceiptLimit) continue
      receipts.delete(oldKey)
      if ('error' in receipt && receipt.error instanceof UnconfirmedMessage) onUnconfirmedEvicted(receipt.error.thread.id)
    }
  }

  async function result(receipt?: Receipt) {
    if (!receipt) throw new AppError('messageDeliveryUnknown', 502)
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
        return { key, error: receipt.error }
      }
    }
  }

  return {
    submit,
    read: (workspace: string, id: string) => result(receipts.get(keyFor(workspace, id))),
    isUnconfirmed: (threadId: string) => Boolean(unconfirmed(threadId)),
    confirmTurn(threadId: string, turnId: string) {
      const entry = unconfirmed(threadId)
      if (entry && entry.error.previousTurnId !== turnId) receipts.set(entry.key, { thread: entry.error.thread, turnId })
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
