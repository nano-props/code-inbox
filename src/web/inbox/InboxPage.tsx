import { displayError, t } from '#/web/i18n/index.ts'
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showsChat } from '#/web/inbox/inbox-routes.ts'
import { ChatComposer } from '#/web/inbox/chat/ChatComposer.tsx'
import { ChatTranscript } from '#/web/inbox/chat/ChatTranscript.tsx'
import { ChatNoticeContent, FloatingChatNotice } from '#/web/inbox/chat/ChatNotice.tsx'
import type { ChatNotice } from '#/web/inbox/chat/ChatNotice.tsx'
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
    const historyReady = computed(() => inbox.threadHistoryPhase === 'ready')
    const updateLayout = () => (compact.value = compactLayout.matches)
    const starting = computed(() => inbox.catalogPhase !== 'ready')
    const startupError = computed(() => session.error ?? inbox.catalogError)
    const mobileListLoading = computed(() => compact.value && !mobileChat.value
      && (starting.value || (inbox.threadsPhase === 'loading' && !inbox.threads.length)))
    const hasRetriedStartup = ref(false)
    const retryingStartup = computed(() => hasRetriedStartup.value && starting.value && !startupError.value)
    const retryingNavigation = ref<number>()
    const chatNotice = computed<ChatNotice | undefined>(() => {
      if (!chatVisible.value) return
      if (starting.value) {
        const error = startupError.value
        const label = t(typeof router.currentRoute.value.params.threadId === 'string' ? 'loadingThread' : 'loading')
        if (error || retryingStartup.value) {
          return {
            label: error ? displayError(error) : label,
            tone: error ? 'error' : undefined,
            actions: [{ label: t('retry'), run: retryStartup, busy: retryingStartup.value }],
            placement: 'center',
          }
        }
        return { label, placement: 'initial' }
      }
      if (!inbox.activeWorkspaceId) return
      if (!inbox.hasActiveBackend) return { label: t('noAgentsInstalled'), tone: 'warning', placement: 'center' }
      const reconnecting = inbox.connection === 'reconnecting'
      const reconnect = inbox.connection === 'offline' || reconnecting
        ? { label: t('reconnect'), run: inbox.reconnectEvents, busy: reconnecting }
        : undefined
      const recovering = inbox.threadSync === 'recovery'
      const recoveryPlacement = historyReady.value ? 'floating' : 'docked'
      const error = inbox.threadHistoryError
      const retrying = retryingNavigation.value === inbox.navigation
      if (error || retrying) {
        const placement = historyReady.value || recovering || reconnect ? recoveryPlacement : 'center'
        const retry = { label: t('retry'), run: retryThreadHistory, busy: retrying }
        const label = error
          ? (historyReady.value ? 'threadSyncFailed' : 'threadLoadFailed')
          : (historyReady.value ? 'syncingThread' : 'loadingThread')
        return {
          label: error && placement === 'center' ? displayError(error) : t(label),
          tone: error ? 'error' : undefined,
          actions: reconnect ? [retry, reconnect] : [retry],
          placement,
        }
      }
      if (reconnect) {
        return {
          label: t(reconnecting ? 'connecting' : 'liveDisconnected'),
          tone: reconnecting ? undefined : 'warning',
          actions: reconnecting && historyReady.value ? undefined : [reconnect],
          placement: recoveryPlacement,
        }
      }
      if (inbox.loadingThreadHistory) {
        return { label: t('loadingThread'), placement: recovering ? 'docked' : 'initial' }
      }
      if (historyReady.value && (inbox.connection === 'connecting' || inbox.threadSync === 'initial')) {
        return { label: t('syncingThread'), placement: 'initial' }
      }
      if (historyReady.value && recovering) return { label: t('syncingThread'), placement: 'floating' }
    })

    async function retryThreadHistory() {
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
      if (!startupError.value) return
      hasRetriedStartup.value = true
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
            <ThreadSidebar compact={compact.value} starting={starting.value} listOnly={!chatVisible.value}>
              {() => mobileListLoading.value && (
                <LoadStatus error={startupError.value} retry={retryStartup} busy={retryingStartup.value} />
              )}
            </ThreadSidebar>
          ),
          chat: () => {
            const notice = chatNotice.value
            const placement = notice?.placement
            const floating = placement === 'floating'
            const keepTranscriptSpace = chatVisible.value && historyReady.value
            const showFloatingNotice = chatVisible.value && Boolean(inbox.selectedThreadId) && (!notice || floating)
            return (
              <>
                <ThreadToolbar starting={starting.value} onBack={() => void inbox.showThreadList({ forgetThread: true })} />
                <div class={[
                  'flex flex-1 flex-col',
                  placement === 'center' ? 'min-h-24' : keepTranscriptSpace ? 'chat-transcript-ready' : 'min-h-0',
                  (placement === 'center' || showFloatingNotice) && 'relative',
                ]}>
                  <ChatTranscript hideEmptyState={Boolean(notice) && !floating} />
                  {showFloatingNotice && (
                    <FloatingChatNotice
                      key={inbox.navigation}
                      notice={floating ? notice : undefined}
                    />
                  )}
                  {notice && (placement === 'initial' || placement === 'center') && (
                    <div class="pointer-events-none absolute inset-0 z-10 grid grid-rows-[minmax(0,1fr)] place-items-center p-2">
                      <ChatNoticeContent notice={notice} />
                    </div>
                  )}
                </div>
                {notice && placement === 'docked' && (
                  <div class="flex shrink-0 justify-center px-2 py-1"><ChatNoticeContent notice={notice} /></div>
                )}
                {!starting.value && inbox.hasActiveBackend && (
                  <div class={(keepTranscriptSpace || placement === 'center' || placement === 'docked') && 'min-h-0 overflow-y-auto'}>
                    <ChatComposer chatVisible={chatVisible.value} />
                  </div>
                )}
              </>
            )
          },
        }}
      </InboxSplitLayout>
    )
  },
})
