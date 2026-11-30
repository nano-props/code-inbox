import { defineStore } from 'pinia'
import { onScopeDispose, ref } from 'vue'
import { AppError } from '#/shared/errors.ts'
import { asError } from '#/web/i18n/index.ts'
import { api } from '#/web/api-client.ts'
import type { SessionStatus } from '#/shared/sessions.ts'

export const useSession = defineStore('session', () => {
  const phase = ref<'checking' | 'ready' | 'login' | 'error'>('checking')
  const required = ref(false)
  const busy = ref(false)
  const error = ref<Error | null>(null)
  let sessionCheck: AbortController | undefined

  onScopeDispose(() => sessionCheck?.abort())

  function update(status: SessionStatus) {
    required.value = status.required
    phase.value = status.signedIn ? 'ready' : 'login'
  }

  async function checkSession() {
    sessionCheck?.abort()
    const check = new AbortController()
    sessionCheck = check
    phase.value = 'checking'
    error.value = null
    try {
      const status = await api.getSession(check.signal)
      if (!check.signal.aborted) update(status)
    } catch (cause) {
      if (check.signal.aborted) return
      error.value = asError(cause)
      phase.value = 'error'
    } finally {
      if (sessionCheck === check) sessionCheck = undefined
    }
  }

  async function signIn(password: string) {
    if (busy.value) return
    busy.value = true
    error.value = null
    try {
      update(await api.signIn(password))
    } catch (cause) {
      error.value = asError(cause)
    } finally {
      busy.value = false
    }
  }

  async function signOut() {
    if (busy.value) return
    busy.value = true
    error.value = null
    try {
      update(await api.signOut())
    } catch (cause) {
      error.value = asError(cause)
    } finally {
      busy.value = false
    }
  }

  function showLogin() {
    if (phase.value === 'ready') {
      phase.value = 'login'
      error.value = new AppError('signInRequired', 401)
    }
  }

  return { phase, required, busy, error, checkSession, signIn, signOut, showLogin }
})
