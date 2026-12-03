import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { threadEventStream } from '#/server/threads/thread-event-stream.ts'
import type { PendingThreadEvent } from '#/server/threads/thread-service.ts'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

test('SSE coalesces snapshots, resumes draining when read, and cleans up on abort', async () => {
  const signal = new AbortController()
  const decoder = new TextDecoder()
  let publish: (event: PendingThreadEvent) => void = () => {}
  let unsubscribed = false
  let reads = 0
  const reader = threadEventStream({
    subscribe(workspace, listener) {
      expect(workspace).toBe('/workspace')
      publish = listener
      return () => { unsubscribed = true }
    },
    live() {
      reads++
      return { approvals: [], revision: 0 }
    },
  }, '/workspace', signal.signal, () => true).getReader()

  try {
    expect(decoder.decode((await reader.read()).value)).toBe(': connected\n\n')
    publish({ type: 'threadListInvalidated' })
    publish({ type: 'live', threadId: 'thread', revision: 1 })
    publish({ type: 'live', threadId: 'thread', revision: 2 })
    jest.advanceTimersToNextTimer()
    expect(reads).toBe(0)
    expect(decoder.decode((await reader.read()).value)).toBe('data: {"type":"threadListInvalidated"}\n\n')
    expect(decoder.decode((await reader.read()).value)).toBe(
      'data: {"type":"live","threadId":"thread","live":{"approvals":[],"revision":2}}\n\n',
    )
    expect(reads).toBe(1)
    publish({ type: 'threadPlacementChanged', threadId: 'thread', action: 'archive', revision: 2 })
    expect(jest.getTimerCount()).toBe(2)
  } finally {
    signal.abort()
  }
  expect(unsubscribed).toBe(true)
  expect(jest.getTimerCount()).toBe(0)
  expect((await reader.read()).done).toBe(true)
})

test('a waiting reader receives each queued frame once', async () => {
  const signal = new AbortController()
  const decoder = new TextDecoder()
  let publish: (event: PendingThreadEvent) => void = () => {}
  const reader = threadEventStream({
    subscribe(_workspace, listener) {
      publish = listener
      return () => {}
    },
    live: () => ({ approvals: [], revision: 0 }),
  }, '/workspace', signal.signal, () => true).getReader()

  try {
    await reader.read()
    const renamed = reader.read()
    const archived = reader.read()
    publish({ type: 'threadRenamed', threadId: 'thread', name: 'Updated', revision: 1 })
    publish({ type: 'threadPlacementChanged', threadId: 'thread', action: 'archive', revision: 2 })
    jest.advanceTimersToNextTimer()
    expect(decoder.decode((await renamed).value)).toStartWith('data: {"type":"threadRenamed"')
    expect(decoder.decode((await archived).value)).toStartWith('data: {"type":"threadPlacementChanged"')
    // Give a repeat queued for the next batch a chance to reach the reader.
    jest.advanceTimersByTime(80)
  } finally {
    signal.abort()
  }
  expect((await reader.read()).done).toBe(true)
})

test('idle streams send a heartbeat event and stop the interval on cancellation', async () => {
  const isValid = jest.fn(() => true)
  const reader = threadEventStream({ subscribe: () => () => {}, live: () => ({ approvals: [], revision: 0 }) },
    '/workspace', new AbortController().signal, isValid).getReader()
  try {
    await reader.read()
    const heartbeat = reader.read()
    jest.advanceTimersByTime(15_000)
    expect(new TextDecoder().decode((await heartbeat).value)).toBe('event: heartbeat\ndata: keepalive\n\n')
    await reader.cancel()
    jest.advanceTimersByTime(15_000)
    expect(isValid).toHaveBeenCalledTimes(1)
  } finally {
    await reader.cancel()
  }
})
