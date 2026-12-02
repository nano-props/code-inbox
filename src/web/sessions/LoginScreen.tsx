import { displayError, t } from '#/web/i18n/index.ts'
import { defineComponent, ref } from 'vue'
import { CircleAlert, LoaderCircle } from '@lucide/vue'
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
      <ScrollArea class="h-dvh">
        <main class="grid min-h-dvh place-items-center p-4 bg-navigation">
          <section class="w-[min(100%,_23rem)] overflow-hidden border border-edge rounded-xl bg-raised shadow-inbox-lg" aria-labelledby="login-title">
            <div class="flex items-center gap-[0.45rem] py-[0.7rem] px-[0.95rem] border-b border-b-line bg-navigation">
              <img class="brand-icon" src={inboxIcon} alt="" />
              <h1 id="login-title" class="text-ui font-semibold">Code Inbox</h1>
            </div>
            <form class="grid gap-[0.45rem] p-4 text-ui" onSubmit={submit}>
              <h2 class="mb-[0.3rem] text-inbox-base font-semibold">{t('signIn')}</h2>
              <label class="font-semibold" for="login-password">{t('password')}</label>
              <input
                id="login-password"
                class="mb-[0.35rem] min-h-9 w-full rounded-md border border-input-edge bg-control px-[0.55rem] py-[0.35rem] text-inbox-base"
                name="password"
                type="password"
                autocomplete="current-password"
                value={password.value}
                onInput={(event) => (password.value = (event.target as HTMLInputElement).value)}
                required
              />
              {session.error && (
                <p class="flex items-center gap-[0.35rem] text-danger-text" role="alert">
                  <CircleAlert class="flex-none" size={15} />
                  {displayError(session.error)}
                </p>
              )}
              <button class="small-primary mt-[0.35rem] min-h-9" type="submit" disabled={session.busy} aria-busy={session.busy || undefined}>
                {session.busy && <LoaderCircle class="me-1.5 flex-none motion-safe:animate-spin" size={14} aria-hidden="true" />}
                {t('signIn')}
              </button>
            </form>
          </section>
        </main>
      </ScrollArea>
    )
  },
})
