import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { App } from '#/web/app.tsx'
import { router } from '#/web/router.ts'
import { i18n } from '#/web/i18n/index.ts'
import { useSession } from '#/web/sessions/session-store.ts'
import { usePreferences } from '#/web/settings/preferences-store.ts'
import '#/web/styles/global.css'

const pinia = createPinia()
const app = createApp(App).use(pinia).use(i18n).use(router)
usePreferences(pinia)
void useSession(pinia).checkSession()
await router.isReady()
app.mount('#root')
