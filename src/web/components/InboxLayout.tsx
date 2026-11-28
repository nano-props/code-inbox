import { t } from '../i18n/index.ts'
import { defineComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ChatComposer } from './ChatComposer.tsx'
import { ChatTranscript } from './ChatTranscript.tsx'
import { ConversationSidebar } from './ConversationSidebar.tsx'
import { ConversationToolbar } from './ConversationToolbar.tsx'
import { useInbox } from '../stores/inbox.ts'
import { usePreferences } from '../stores/preferences.ts'

export const InboxLayout = defineComponent({
  name: 'InboxLayout',
  setup() {
    const inbox = useInbox()
    const router = useRouter()
    const preferences = usePreferences()
    const mobileChat = ref(Boolean(inbox.selectedId))
    const compactLayout = window.matchMedia('(max-width: 680px)')
    const compact = ref(compactLayout.matches)
    const updateLayout = () => (compact.value = compactLayout.matches)

    let lastWorkspace = inbox.activeWorkspaceId
    watch(
      () => inbox.navigation,
      () => {
        if (lastWorkspace !== inbox.activeWorkspaceId || inbox.selectedId) {
          mobileChat.value = Boolean(inbox.selectedId)
        }
        lastWorkspace = inbox.activeWorkspaceId
      },
    )
    onMounted(() => {
      compactLayout.addEventListener('change', updateLayout)
      void inbox.start(router)
    })
    onUnmounted(() => {
      compactLayout.removeEventListener('change', updateLayout)
      inbox.stop()
    })

    return () => (
      <main class={['shell', mobileChat.value && 'show-chat', preferences.sidebarCollapsed && 'sidebar-collapsed']}>
        <div class="sidebar-pane" inert={compact.value ? mobileChat.value : preferences.sidebarCollapsed}>
          <ConversationSidebar onReveal={() => (mobileChat.value = false)} onOpenChat={() => (mobileChat.value = true)} />
        </div>
        <section class="chat" aria-label={t('chat')} inert={compact.value && !mobileChat.value}>
          <ConversationToolbar onBack={() => (mobileChat.value = false)} />
          <ChatTranscript />
          <ChatComposer />
        </section>
      </main>
    )
  },
})
