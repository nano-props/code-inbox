import { defineComponent, onBeforeMount, onUnmounted } from 'vue'
import { RouterView } from 'vue-router'
import { LoginScreen } from './components/LoginScreen.tsx'
import { SessionScreen } from './components/SessionScreen.tsx'
import { unauthorizedEvent } from './api.ts'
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
      return <SessionScreen />
    }
  },
})
