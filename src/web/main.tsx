import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { App } from './app.tsx'
import { router } from './router.ts'
import { i18n } from './i18n/index.ts'
import './styles.css'

const app = createApp(App).use(createPinia()).use(i18n).use(router)
await router.isReady()
app.mount('#root')
