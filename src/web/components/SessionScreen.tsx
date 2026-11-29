import { RotateCw } from '@lucide/vue'
import { defineComponent } from 'vue'
import { displayError, t } from '../i18n/index.ts'
import { useAuth } from '../stores/auth.ts'
import { usePreferences } from '../stores/preferences.ts'
import { SidebarBrand } from './SidebarBrand.tsx'

export const SessionScreen = defineComponent({
  setup() {
    const auth = useAuth()
    const preferences = usePreferences()

    return () => (
      <main class={['shell', 'session-check', preferences.sidebarCollapsed && 'sidebar-collapsed']}>
        <div class="sidebar-pane" aria-hidden="true">
          <div class="sidebar"><SidebarBrand /></div>
        </div>
        <div class="chat" aria-hidden="true">
          <div class="chat-heading" />
        </div>
        <div class="sidebar-bottom session-status">
          {auth.error ? (
            <p class="connection-label session-error" role="alert">{displayError(auth.error)}</p>
          ) : (
            <p class="connection-label" role="status">
              <span class="connection" aria-hidden="true" />
              <span class="sr-only">{t('connecting')}</span>
            </p>
          )}
          <button
            class={auth.error ? 'quiet-button' : 'icon-button'}
            type="button"
            aria-label={t('retry')}
            title={t('retry')}
            onClick={() => void auth.checkSession()}
          >
            <RotateCw size={15} aria-hidden="true" />
            {auth.error && t('retry')}
          </button>
        </div>
      </main>
    )
  },
})
