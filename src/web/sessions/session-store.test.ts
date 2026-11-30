import { expect, test } from 'bun:test'
import { createPinia } from 'pinia'
import { api } from '#/web/api-client.ts'
import type { SessionStatus } from '#/shared/sessions.ts'
import { useSession } from '#/web/sessions/session-store.ts'

test('retry aborts a pending session check and ignores a late result', async () => {
  const originalGetSession = api.getSession
  const first = Promise.withResolvers<SessionStatus>()
  const session = useSession(createPinia())
  let firstSignal: AbortSignal | undefined

  try {
    api.getSession = (signal) => {
      firstSignal = signal
      return first.promise
    }
    const pending = session.checkSession()

    api.getSession = async () => ({ required: true, signedIn: true })
    await session.checkSession()
    expect(firstSignal?.aborted).toBe(true)
    expect(session.phase).toBe('ready')

    first.resolve({ required: true, signedIn: false })
    await pending
    expect(session.phase).toBe('ready')
    expect(session.error).toBeNull()
  } finally {
    api.getSession = originalGetSession
    session.$dispose()
  }
})
