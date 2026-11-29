import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { App } from './app.tsx'
import { router } from './router.ts'
import { i18n } from './i18n/index.ts'
import { useAuth } from './stores/auth.ts'
import { usePreferences } from './stores/preferences.ts'
import './styles.css'

const pinia = createPinia()
const app = createApp(App).use(pinia).use(i18n).use(router)
usePreferences(pinia)
void useAuth(pinia).checkSession()
await router.isReady()
app.mount('#root')
