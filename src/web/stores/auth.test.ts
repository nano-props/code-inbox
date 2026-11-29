import { expect, test } from 'bun:test'
import { createPinia } from 'pinia'
import { api } from '#/web/api.ts'
import type { AuthStatus } from '#/web/api.ts'
import { useAuth } from '#/web/stores/auth.ts'

test('retry aborts a pending session check and ignores a late result', async () => {
  const originalAuth = api.auth
  const first = Promise.withResolvers<AuthStatus>()
  const auth = useAuth(createPinia())
  let firstSignal: AbortSignal | undefined

  try {
    api.auth = (signal) => {
      firstSignal = signal
      return first.promise
    }
    const pending = auth.checkSession()

    api.auth = async () => ({ required: true, signedIn: true })
    await auth.checkSession()
    expect(firstSignal?.aborted).toBe(true)
    expect(auth.phase).toBe('ready')

    first.resolve({ required: true, signedIn: false })
    await pending
    expect(auth.phase).toBe('ready')
    expect(auth.error).toBeNull()
  } finally {
    api.auth = originalAuth
    auth.$dispose()
  }
})
