import type { ThreadEvent } from '#/shared/threads.ts'
import type { PendingThreadEvent, createThreadService } from '#/server/threads/thread-service.ts'

const batchDelay = 80
const heartbeatInterval = 15_000

export function threadEventStream(
  threadService: Pick<ReturnType<typeof createThreadService>, 'subscribe' | 'live'>,
  workspace: string,
  signal: AbortSignal,
  isValid: () => boolean,
) {
  const encoder = new TextEncoder()
  const pending = new Map<string, PendingThreadEvent>()
  let batch: ReturnType<typeof setTimeout> | undefined
  let batchReady = false
  let cleanup = () => {}
  let resume = () => {}

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (data: string) => controller.enqueue(encoder.encode(data))
      const hasSpace = () => (controller.desiredSize ?? 0) > 0

      const flush = () => {
        for (const [key, event] of pending) {
          if (!hasSpace()) return
          // Enqueue can wake a reader immediately.
          pending.delete(key)
          let payload: ThreadEvent
          if (event.type === 'live') {
            const live = threadService.live(event.threadId)
            // The runtime can be evicted after the notification was queued.
            payload = { type: 'live', threadId: event.threadId, live: { ...live, revision: Math.max(live.revision, event.revision) } }
          } else payload = event
          write(`data: ${JSON.stringify(payload)}\n\n`)
        }
        batchReady = false
      }

      const schedule = () => {
        if (!hasSpace() || !pending.size || batch !== undefined) return
        if (batchReady) {
          flush()
        } else {
          batch = setTimeout(() => {
            batch = undefined
            batchReady = true
            flush()
          }, batchDelay)
        }
      }
      resume = schedule

      const unsubscribe = threadService.subscribe(workspace, (event) => {
        const key = 'threadId' in event ? `${event.type}:${event.threadId}` : event.type
        if (event.type === 'threadPlacementChanged' && event.action !== 'unarchive') pending.delete(`live:${event.threadId}`)
        pending.delete(key)
        pending.set(key, event)
        schedule()
      })
      const close = () => {
        cleanup()
        controller.close()
      }
      const heartbeat = setInterval(() => {
        if (!isValid()) return close()
        if (!pending.size && hasSpace()) write(': keepalive\n\n')
      }, heartbeatInterval)
      cleanup = () => {
        clearTimeout(batch)
        clearInterval(heartbeat)
        pending.clear()
        unsubscribe()
        signal.removeEventListener('abort', close)
      }
      write(': connected\n\n')
      if (signal.aborted) close()
      else signal.addEventListener('abort', close, { once: true })
    },
    pull() { resume() },
    cancel() { cleanup() },
  })
}
