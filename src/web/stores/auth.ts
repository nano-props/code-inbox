import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api } from '../api.ts'
import type { AuthStatus } from '../api.ts'

export const useAuth = defineStore('auth', () => {
  const phase = ref<'loading' | 'ready' | 'login' | 'error'>('loading')
  const required = ref(false)
  const busy = ref(false)
  const error = ref('')

  function update(status: AuthStatus) {
    required.value = status.required
    phase.value = status.signedIn ? 'ready' : 'login'
  }

  async function start() {
    phase.value = 'loading'
    error.value = ''
    try {
      update(await api.auth())
    } catch (cause) {
      phase.value = 'error'
      error.value = cause instanceof Error ? cause.message : String(cause)
    }
  }

  async function signIn(password: string) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      update(await api.login(password))
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      busy.value = false
    }
  }

  async function signOut() {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      update(await api.logout())
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      busy.value = false
    }
  }

  function showLogin() {
    if (phase.value === 'ready') {
      phase.value = 'login'
      error.value = 'Sign in to continue.'
    }
  }

  return { phase, required, busy, error, start, signIn, signOut, showLogin }
})
