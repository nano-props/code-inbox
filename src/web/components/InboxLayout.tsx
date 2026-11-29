import { t } from '#/web/i18n/index.ts'
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showsChat } from '#/web/inbox-routes.ts'
import { ChatComposer } from '#/web/components/ChatComposer.tsx'
import { ChatTranscript } from '#/web/components/ChatTranscript.tsx'
import { ConversationSidebar } from '#/web/components/ConversationSidebar.tsx'
import { ConversationToolbar } from '#/web/components/ConversationToolbar.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { useAuth } from '#/web/stores/auth.ts'
import { useInbox } from '#/web/stores/inbox.ts'
import { usePreferences } from '#/web/stores/preferences.ts'

export const InboxLayout = defineComponent({
  name: 'InboxLayout',
  setup() {
    const inbox = useInbox()
    const auth = useAuth()
    const router = useRouter()
    const preferences = usePreferences()
    const mobileChat = computed(() => showsChat(router.currentRoute.value))
    const compactLayout = window.matchMedia('(max-width: 680px)')
    const compact = ref(compactLayout.matches)
    const updateLayout = () => (compact.value = compactLayout.matches)
    const starting = computed(() => inbox.catalogPhase !== 'ready')
    const startupError = computed(() => auth.error ?? inbox.catalogError)
    const mobileListLoading = computed(() => compact.value && !mobileChat.value
      && (starting.value || (inbox.threadsPhase === 'loading' && !inbox.threads.length)))

    function retryStartup() {
      return auth.phase === 'ready' ? inbox.loadWorkspaces() : auth.checkSession()
    }

    onMounted(() => {
      compactLayout.addEventListener('change', updateLayout)
    })
    watch(() => auth.phase, (phase) => {
      if (phase === 'ready') void inbox.start(router)
    }, { immediate: true })
    onBeforeUnmount(() => {
      compactLayout.removeEventListener('change', updateLayout)
      inbox.stop()
    })

    return () => (
      <main class={['shell', starting.value && 'starting', mobileChat.value && 'show-chat', preferences.sidebarCollapsed && 'sidebar-collapsed']}>
        <div class="sidebar-pane" inert={compact.value ? mobileChat.value : preferences.sidebarCollapsed}>
          <ConversationSidebar compact={compact.value} starting={starting.value}>
            {() => mobileListLoading.value && (
              <LoadStatus error={startupError.value} retry={retryStartup} retryWhileLoading={auth.phase === 'checking'} />
            )}
          </ConversationSidebar>
        </div>
        <section class="chat" aria-label={t('chat')} inert={compact.value && !mobileChat.value}>
          <ConversationToolbar starting={starting.value} onBack={() => void inbox.showConversationList()} />
          <ChatTranscript
            starting={starting.value}
            startupError={startupError.value}
            retryStartup={compact.value && !mobileChat.value ? undefined : retryStartup}
            checkingSession={auth.phase === 'checking'}
            openingConversation={typeof router.currentRoute.value.params.threadId === 'string'}
          />
          {!starting.value && <ChatComposer />}
        </section>
      </main>
    )
  },
})
