import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showsChat } from '#/web/inbox-routes.ts'
import { ChatComposer } from '#/web/components/ChatComposer.tsx'
import { ChatTranscript } from '#/web/components/ChatTranscript.tsx'
import { ConversationSidebar } from '#/web/components/ConversationSidebar.tsx'
import { ConversationToolbar } from '#/web/components/ConversationToolbar.tsx'
import { InboxSplitLayout } from '#/web/components/InboxSplitLayout.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { useAuth } from '#/web/stores/auth.ts'
import { useInbox } from '#/web/stores/inbox.ts'

export const InboxLayout = defineComponent({
  name: 'InboxLayout',
  setup() {
    const inbox = useInbox()
    const auth = useAuth()
    const router = useRouter()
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
      <InboxSplitLayout compact={compact.value} showChat={mobileChat.value} starting={starting.value}>
        {{
          sidebar: () => (
            <ConversationSidebar compact={compact.value} starting={starting.value}>
              {() => mobileListLoading.value && (
                <LoadStatus error={startupError.value} retry={retryStartup} retryWhileLoading={auth.phase === 'checking'} />
              )}
            </ConversationSidebar>
          ),
          chat: () => (
            <>
              <ConversationToolbar starting={starting.value} onBack={() => void inbox.showConversationList()} />
              <ChatTranscript
                starting={starting.value}
                startupError={startupError.value}
                retryStartup={compact.value && !mobileChat.value ? undefined : retryStartup}
                checkingSession={auth.phase === 'checking'}
                openingConversation={typeof router.currentRoute.value.params.threadId === 'string'}
              />
              {!starting.value && <ChatComposer />}
            </>
          ),
        }}
      </InboxSplitLayout>
    )
  },
})
