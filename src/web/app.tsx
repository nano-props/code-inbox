import { defineComponent, onBeforeMount, onUnmounted } from 'vue'
import { RouterView } from 'vue-router'
import { LoginScreen } from './components/LoginScreen.tsx'
import { unauthorizedEvent } from './api.ts'
import { displayError, t } from './i18n/index.ts'
import { useAuth } from './stores/auth.ts'

export const App = defineComponent({
  name: 'CodeInbox',
  setup() {
    const auth = useAuth()
    onBeforeMount(() => window.addEventListener(unauthorizedEvent, auth.showLogin))
    onUnmounted(() => window.removeEventListener(unauthorizedEvent, auth.showLogin))
    return () => {
      if (auth.phase === 'ready') return <RouterView />
      if (auth.phase === 'login') return <LoginScreen />
      return (
        <main class="session-check">
          {auth.error ? (
            <p role="alert">{displayError(auth.error)}</p>
          ) : (
            <p role="status">{t('connecting')}</p>
          )}
          <button type="button" onClick={() => void auth.checkSession()}>{t('retry')}</button>
        </main>
      )
    }
  },
})
