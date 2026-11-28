import { displayError, t } from '../i18n/index.ts'
import { defineComponent, ref } from 'vue'
import { CircleAlert } from '@lucide/vue'
import inboxIcon from '../inbox-icon.svg?no-inline'
import { useAuth } from '../stores/auth.ts'
import { ScrollArea } from './ScrollArea.tsx'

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
      <ScrollArea class="login-scroll">
        <main class="login-screen">
          <section class="login-panel" aria-labelledby="login-title">
            <div class="login-heading">
              <img class="brand-icon" src={inboxIcon} alt="" />
              <h1 id="login-title">Codex Inbox</h1>
            </div>
            {auth.phase === 'loading' && (
              <p class="login-status" role="status">
                {t('connecting')}
              </p>
            )}
            {auth.phase === 'error' && (
              <div class="login-form">
                <p class="login-error" role="alert">
                  {auth.error && displayError(auth.error)}
                </p>
                <button class="small-primary" onClick={() => void auth.start()}>
                  {t('retry')}
                </button>
              </div>
            )}
            {auth.phase === 'login' && (
              <form class="login-form" onSubmit={submit}>
                <h2>{t('signIn')}</h2>
                <label for="login-password">{t('password')}</label>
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
                    {auth.error && displayError(auth.error)}
                  </p>
                )}
                <button class="small-primary" type="submit" disabled={auth.busy}>
                  {auth.busy ? t('signingIn') : t('signIn')}
                </button>
              </form>
            )}
          </section>
        </main>
      </ScrollArea>
    )
  },
})
