import { defineComponent, onBeforeMount, onUnmounted } from 'vue'
import { RouterView } from 'vue-router'
import { LoginScreen } from '#/web/sessions/LoginScreen.tsx'
import { unauthorizedEvent } from '#/web/api-client.ts'
import { useSession } from '#/web/sessions/session-store.ts'

export const App = defineComponent({
  name: 'CodeInbox',
  setup() {
    const session = useSession()
    onBeforeMount(() => window.addEventListener(unauthorizedEvent, session.showLogin))
    onUnmounted(() => window.removeEventListener(unauthorizedEvent, session.showLogin))
    return () => {
      if (session.phase === 'login') return <LoginScreen />
      return <RouterView />
    }
  },
})
