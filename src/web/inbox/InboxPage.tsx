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
    const retryingNavigation = ref<number>()
    const chatNotice = computed(() => {
      if (starting.value || !chatVisible.value || !inbox.activeWorkspaceId || !inbox.hasActiveBackend) return
      if (inbox.connection === 'offline' || inbox.connection === 'reconnecting') {
        const busy = inbox.connection === 'reconnecting'
        return {
          label: t(busy ? 'connecting' : 'liveDisconnected'),
          tone: busy ? undefined : 'warning',
          action: { label: t('reconnect'), run: inbox.reconnectEvents, busy },
        }
      }
      if (inbox.connection === 'connecting') return { label: t('connecting') }
      if (!inbox.awaitingThreadSync) return
      const failed = Boolean(inbox.threadHistoryError)
      const retrying = retryingNavigation.value === inbox.navigation
      return {
        label: t(failed ? 'threadSyncFailed' : 'syncingThread'),
        tone: failed ? 'error' : undefined,
        action: failed || retrying ? { label: t('retry'), run: retryThreadSync, busy: retrying } : undefined,
      }
    })

    async function retryThreadSync() {
      const navigation = inbox.navigation
      if (!inbox.threadHistoryError || retryingNavigation.value === navigation) return
      retryingNavigation.value = navigation
      try {
        await inbox.refreshThreadHistory()
      } finally {
        if (retryingNavigation.value === navigation) retryingNavigation.value = undefined
      }
    }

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
            <ThreadSidebar compact={compact.value} starting={starting.value} showReconnect={!chatVisible.value}>
              {() => mobileListLoading.value && (
                <LoadStatus error={startupError.value} retry={retryStartup} />
              )}
            </ThreadSidebar>
          ),
          chat: () => (
            <>
              <ThreadToolbar starting={starting.value} onBack={() => void inbox.showThreadList({ forgetThread: true })} />
              {chatNotice.value && (
                <div class={[
                  'flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 border-b px-(--transcript-inset) py-1 text-inbox-sm',
                  chatNotice.value.tone === 'error' ? 'border-danger-border bg-danger-surface text-danger-text'
                    : chatNotice.value.tone === 'warning' ? 'border-warning-border bg-warning-surface text-warning-text'
                      : 'border-line bg-muted-surface text-muted',
                ]}>
                  <p class="min-w-0 wrap-anywhere" role={chatNotice.value.tone === 'error' ? 'alert' : 'status'}>{chatNotice.value.label}</p>
                  {chatNotice.value.action && (
                    <button
                      class="quiet-button shrink-0 text-current"
                      type="button"
                      aria-disabled={chatNotice.value.action.busy || undefined}
                      aria-busy={chatNotice.value.action.busy || undefined}
                      onClick={chatNotice.value.action.run}
                    >{chatNotice.value.action.label}</button>
                  )}
                </div>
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
