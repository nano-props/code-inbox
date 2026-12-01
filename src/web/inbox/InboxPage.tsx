import { t } from '#/web/i18n/index.ts'
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showsChat } from '#/web/inbox/inbox-routes.ts'
import { ChatComposer } from '#/web/inbox/chat/ChatComposer.tsx'
import { ChatTranscript } from '#/web/inbox/chat/ChatTranscript.tsx'
import { ThreadSidebar } from '#/web/inbox/threads/ThreadSidebar.tsx'
import { ThreadToolbar } from '#/web/inbox/chat/ThreadToolbar.tsx'
import { InboxSplitLayout } from '#/web/inbox/InboxSplitLayout.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { useSession } from '#/web/sessions/session-store.ts'
import { useInbox } from '#/web/inbox/inbox-store.ts'

export const InboxPage = defineComponent({
  name: 'InboxPage',
  setup() {
    const inbox = useInbox()
    const session = useSession()
    const router = useRouter()
    const mobileChat = computed(() => showsChat(router.currentRoute.value))
    const compactLayout = window.matchMedia('(max-width: 680px)')
    const compact = ref(compactLayout.matches)
    const chatVisible = computed(() => !compact.value || mobileChat.value)
    const updateLayout = () => (compact.value = compactLayout.matches)
    const starting = computed(() => inbox.catalogPhase !== 'ready')
    const startupError = computed(() => session.error ?? inbox.catalogError)
    const mobileListLoading = computed(() => compact.value && !mobileChat.value
      && (starting.value || (inbox.threadsPhase === 'loading' && !inbox.threads.length)))

    function retryStartup() {
      return session.phase === 'ready' ? inbox.loadWorkspaces() : session.checkSession()
    }

    onMounted(() => {
      compactLayout.addEventListener('change', updateLayout)
    })
    watch(() => session.phase, (phase) => {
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
            <ThreadSidebar compact={compact.value} starting={starting.value}>
              {() => mobileListLoading.value && (
                <LoadStatus error={startupError.value} retry={retryStartup} />
              )}
            </ThreadSidebar>
          ),
          chat: () => (
            <>
              <ThreadToolbar starting={starting.value} onBack={() => void inbox.showThreadList({ forgetThread: true })} />
              {!starting.value && chatVisible.value && inbox.activeWorkspaceId && inbox.hasActiveBackend &&
                !inbox.showArchived && inbox.connection === 'offline' && (
                  <p class="shrink-0 border-b border-warning-border bg-warning-surface px-(--transcript-inset) py-2 text-inbox-sm text-warning-text" role="status">
                    {t('refreshToSend')}
                    {(inbox.draft || inbox.draftFiles.length > 0) && <> {t('draftLostOnRefresh')}</>}
                  </p>
                )}
              <ChatTranscript
                starting={starting.value}
                startupError={startupError.value}
                retryStartup={chatVisible.value ? retryStartup : undefined}
                openingThread={typeof router.currentRoute.value.params.threadId === 'string'}
              />
              {!starting.value && inbox.hasActiveBackend && <ChatComposer chatVisible={chatVisible.value} />}
            </>
          ),
        }}
      </InboxSplitLayout>
    )
  },
})
