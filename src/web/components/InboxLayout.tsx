import { t } from '../i18n/index.ts'
import { computed, defineComponent, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showsChat } from '../inbox-routes.ts'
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
    const mobileChat = computed(() => showsChat(router.currentRoute.value))
    const compactLayout = window.matchMedia('(max-width: 680px)')
    const compact = ref(compactLayout.matches)
    const updateLayout = () => (compact.value = compactLayout.matches)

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
          <ConversationSidebar compact={compact.value} />
        </div>
        <section class="chat" aria-label={t('chat')} inert={compact.value && !mobileChat.value}>
          <ConversationToolbar onBack={() => void inbox.showConversationList()} />
          <ChatTranscript />
          <ChatComposer />
        </section>
      </main>
    )
  },
})
