import { defineComponent, onBeforeMount, onUnmounted } from 'vue'
import { RouterView } from 'vue-router'
import { LoginScreen } from '#/web/components/LoginScreen.tsx'
import { unauthorizedEvent } from '#/web/api.ts'
import { useAuth } from '#/web/stores/auth.ts'

export const App = defineComponent({
  name: 'CodeInbox',
  setup() {
    const auth = useAuth()
    onBeforeMount(() => window.addEventListener(unauthorizedEvent, auth.showLogin))
    onUnmounted(() => window.removeEventListener(unauthorizedEvent, auth.showLogin))
    return () => {
      if (auth.phase === 'login') return <LoginScreen />
      return <RouterView />
    }
  },
})
