import { displayError, t } from '#/web/i18n/index.ts'
import { defineComponent, ref } from 'vue'
import { CircleAlert } from '@lucide/vue'
import inboxIcon from '#/web/inbox-icon.svg?no-inline'
import { useSession } from '#/web/sessions/session-store.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'

export const LoginScreen = defineComponent({
  setup() {
    const session = useSession()
    const password = ref('')

    async function submit(event: Event) {
      event.preventDefault()
      if (!password.value) return
      await session.signIn(password.value)
      password.value = ''
    }

    return () => (
      <ScrollArea class="login-scroll">
        <main class="login-screen">
          <section class="login-panel" aria-labelledby="login-title">
            <div class="login-heading">
              <img class="brand-icon" src={inboxIcon} alt="" />
              <h1 id="login-title">Code Inbox</h1>
            </div>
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
              {session.error && (
                <p class="login-error" role="alert">
                  <CircleAlert size={15} />
                  {displayError(session.error)}
                </p>
              )}
              <button class="small-primary" type="submit" disabled={session.busy}>
                {session.busy ? t('signingIn') : t('signIn')}
              </button>
            </form>
          </section>
        </main>
      </ScrollArea>
    )
  },
})
