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

    let lastWorkspace = inbox.activeWorkspaceId
    watch(
      () => inbox.navigation,
      () => {
        mobileChat.value = lastWorkspace === inbox.activeWorkspaceId || Boolean(inbox.selectedId)
        lastWorkspace = inbox.activeWorkspaceId
      },
    )
    onMounted(() => inbox.start(router))
    onUnmounted(inbox.stop)

    return () => (
      <main class={['shell', mobileChat.value && 'show-chat', preferences.sidebarCollapsed && 'sidebar-collapsed']}>
        <ConversationSidebar onReveal={() => (mobileChat.value = false)} />
        <section class="chat" aria-label={t('chat')}>
          <ConversationToolbar onBack={() => (mobileChat.value = false)} />
          <ChatTranscript />
          <ChatComposer />
        </section>
      </main>
    )
  },
})
