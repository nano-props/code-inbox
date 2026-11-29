import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { App } from '#/web/app.tsx'
import { router } from '#/web/router.ts'
import { i18n } from '#/web/i18n/index.ts'
import { useAuth } from '#/web/stores/auth.ts'
import { usePreferences } from '#/web/stores/preferences.ts'
import '#/web/styles.css'

const pinia = createPinia()
const app = createApp(App).use(pinia).use(i18n).use(router)
usePreferences(pinia)
void useAuth(pinia).checkSession()
await router.isReady()
app.mount('#root')
