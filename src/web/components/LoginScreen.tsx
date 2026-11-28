import { defineComponent, ref } from 'vue'
import { CircleAlert, Inbox } from '@lucide/vue'
import { useAuth } from '../stores/auth.ts'

export const LoginScreen = defineComponent({
  setup() {
    const auth = useAuth()
    const password = ref('')

    async function submit(event: Event) {
      event.preventDefault()
      if (!password.value) return
      await auth.signIn(password.value)
      password.value = ''
    }

    return () => (
      <main class="login-screen">
        <section class="login-panel" aria-labelledby="login-title">
          <div class="login-heading">
            <span class="brand-icon">
              <Inbox size={20} />
            </span>
            <h1 id="login-title">Codex Inbox</h1>
          </div>
          {auth.phase === 'loading' && (
            <p class="login-status" role="status">
              Connecting…
            </p>
          )}
          {auth.phase === 'error' && (
            <div class="login-form">
              <p class="login-error" role="alert">
                {auth.error}
              </p>
              <button class="small-primary" onClick={() => void auth.start()}>
                Retry
              </button>
            </div>
          )}
          {auth.phase === 'login' && (
            <form class="login-form" onSubmit={submit}>
              <h2>Sign in</h2>
              <label for="login-password">Password</label>
              <input
                id="login-password"
                name="password"
                type="password"
                autocomplete="current-password"
                value={password.value}
                onInput={(event) => (password.value = (event.target as HTMLInputElement).value)}
                required
              />
              {auth.error && (
                <p class="login-error" role="alert">
                  <CircleAlert size={15} />
                  {auth.error}
                </p>
              )}
              <button class="small-primary" type="submit" disabled={auth.busy}>
                {auth.busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          )}
        </section>
      </main>
    )
  },
})
