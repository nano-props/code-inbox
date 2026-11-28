import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { App } from './app.tsx'
import { router } from './router.ts'
import './styles.css'

const app = createApp(App).use(createPinia()).use(router)
await router.isReady()
app.mount('#root')
