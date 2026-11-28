import { defineComponent, onMounted, onUnmounted } from 'vue'
import { RouterView } from 'vue-router'
import { LoginScreen } from './components/LoginScreen.tsx'
import { unauthorizedEvent } from './api.ts'
import { useAuth } from './stores/auth.ts'
import { usePreferences } from './stores/preferences.ts'

export const App = defineComponent({
  name: 'CodexInbox',
  setup() {
    usePreferences()
    const auth = useAuth()
    onMounted(() => {
      window.addEventListener(unauthorizedEvent, auth.showLogin)
      void auth.start()
    })
    onUnmounted(() => window.removeEventListener(unauthorizedEvent, auth.showLogin))
    return () => (auth.phase === 'ready' ? <RouterView /> : <LoginScreen />)
  },
})
