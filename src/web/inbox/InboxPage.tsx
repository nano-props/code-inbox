import { LoaderCircle } from '@lucide/vue'
import { displayError, t } from '#/web/i18n/index.ts'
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
    const hasRetriedStartup = ref(false)
    const retryingStartup = computed(() => hasRetriedStartup.value && starting.value && !startupError.value)
    const retryingNavigation = ref<number>()
    const chatNotice = computed(() => {
      if (!chatVisible.value) return
      if (starting.value) {
        const error = startupError.value
        const label = t(typeof router.currentRoute.value.params.threadId === 'string' ? 'loadingThread' : 'loading')
        if (error || retryingStartup.value) {
          return {
            label: error ? displayError(error) : label,
            tone: error ? 'error' : undefined,
            actions: [{ label: t('retry'), run: retryStartup, busy: retryingStartup.value }],
          }
        }
        return { label, initialLoading: true }
      }
      if (!inbox.activeWorkspaceId) return
      if (!inbox.hasActiveBackend) return { label: t('noAgentsInstalled'), tone: 'warning' }
      const reconnecting = inbox.connection === 'reconnecting'
      const reconnect = inbox.connection === 'offline' || reconnecting
        ? { label: t('reconnect'), run: inbox.reconnectEvents, busy: reconnecting }
        : undefined
      const historyLoaded = inbox.threadHistoryPhase === 'ready'
      const syncing = inbox.threadSync && historyLoaded
      const error = inbox.threadHistoryError
      const retrying = retryingNavigation.value === inbox.navigation
      if (error || retrying) {
        const docked = historyLoaded || inbox.threadSync === 'recovery' || Boolean(reconnect)
        const retry = { label: t('retry'), run: retryThreadHistory, busy: retrying }
        const label = error
          ? (historyLoaded ? 'threadSyncFailed' : 'threadLoadFailed')
          : (historyLoaded ? 'syncingThread' : 'loadingThread')
        return {
          label: error && !docked ? displayError(error) : t(label),
          tone: error ? 'error' : undefined,
          actions: reconnect ? [retry, reconnect] : [retry],
          docked,
        }
      }
      if (reconnect) {
        return {
          label: t(reconnecting ? 'connecting' : 'liveDisconnected'),
          tone: reconnecting ? undefined : 'warning',
          actions: [reconnect],
          docked: true,
        }
      }
      if (inbox.loadingThreadHistory) {
        const recovering = inbox.threadSync === 'recovery'
        return { label: t('loadingThread'), initialLoading: !recovering, docked: recovering }
      }
      if (syncing) return { label: t('syncingThread'), docked: true }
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
            const noticeInTranscript = notice && !notice.docked && !notice.initialLoading
            const status = notice && (
              <div class={[
                'flex min-w-0 items-center justify-center gap-x-2 text-muted',
                notice.docked
                  ? 'min-h-8 max-w-full flex-wrap gap-y-0.5 text-inbox-sm'
                  : 'max-h-full max-w-[min(100%,24rem)] flex-col gap-y-1 overflow-hidden text-center text-ui',
                noticeInTranscript && 'rounded-panel bg-canvas px-4 py-2',
                notice.initialLoading && 'delayed-loading',
                notice.actions && 'pointer-events-auto',
              ]}>
                <p class="flex min-h-0 min-w-0 items-center gap-2 overflow-y-auto wrap-anywhere" role={notice.tone === 'error' ? 'alert' : 'status'}>
                  {notice.tone
                    ? <span class={['size-1.5 shrink-0 rounded-full', notice.tone === 'error' ? 'bg-danger-text' : 'bg-warning-text']} aria-hidden="true" />
                    : <LoaderCircle class="size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />}
                  <span>{notice.label}</span>
                </p>
                {notice.actions?.map(action => (
                  <button
                    key={action.label}
                    class="quiet-button shrink-0 font-medium text-ink"
                    type="button"
                    aria-disabled={action.busy || undefined}
                    aria-busy={action.busy || undefined}
                    onClick={action.run}
                  >{action.label}</button>
                ))}
              </div>
            )
            return (
              <>
                <ThreadToolbar starting={starting.value} onBack={() => void inbox.showThreadList({ forgetThread: true })} />
                <div class={['flex flex-1 flex-col', noticeInTranscript ? 'relative min-h-24' : 'min-h-0']}>
                  <ChatTranscript hideEmptyState={Boolean(notice)} />
                  {notice && !notice.docked && (
                    <div class="pointer-events-none absolute inset-0 z-10 grid grid-rows-[minmax(0,1fr)] place-items-center p-2">
                      {status}
                    </div>
                  )}
                </div>
                {notice?.docked && <div class="flex shrink-0 justify-center px-2 py-1">{status}</div>}
                {!starting.value && inbox.hasActiveBackend && (
                  <ChatComposer class={notice && !notice.initialLoading && 'min-h-0 overflow-y-auto'} chatVisible={chatVisible.value} />
                )}
              </>
            )
          },
        }}
      </InboxSplitLayout>
    )
  },
})
