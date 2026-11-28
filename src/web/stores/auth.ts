import { defineStore } from 'pinia'
import { ref } from 'vue'
import { AppError } from '../../shared/errors.ts'
import { asError } from '../i18n/index.ts'
import { api } from '../api.ts'
import type { AuthStatus } from '../api.ts'

export const useAuth = defineStore('auth', () => {
  const phase = ref<'loading' | 'ready' | 'login' | 'error'>('loading')
  const required = ref(false)
  const busy = ref(false)
  const error = ref<Error | null>(null)

  function update(status: AuthStatus) {
    required.value = status.required
    phase.value = status.signedIn ? 'ready' : 'login'
  }

  async function start() {
    phase.value = 'loading'
    error.value = null
    try {
      update(await api.auth())
    } catch (cause) {
      phase.value = 'error'
      error.value = asError(cause)
    }
  }

  async function signIn(password: string) {
    if (busy.value) return
    busy.value = true
    error.value = null
    try {
      update(await api.login(password))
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
      update(await api.logout())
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

  return { phase, required, busy, error, start, signIn, signOut, showLogin }
})
