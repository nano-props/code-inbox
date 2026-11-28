import { i18n, t } from '../i18n/index.ts'
import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, Transition } from 'vue'
import { Archive, ChevronDown, LogOut, MessageCircle, Plus, Search } from '@lucide/vue'
import inboxIcon from '../inbox-icon.svg?no-inline'
import { useAuth } from '../stores/auth.ts'
import { titleFor, useInbox } from '../stores/inbox.ts'
import { usePreferences } from '../stores/preferences.ts'
import { AppearanceSettings } from './AppearanceSettings.tsx'
import { ConversationActions } from './ConversationActions.tsx'
import { ScrollArea } from './ScrollArea.tsx'
import { WorkspaceNavigation } from './WorkspaceNavigation.tsx'

function formatDate(timestamp: number) {
  const date = new Date(timestamp * 1000)
  return new Intl.DateTimeFormat(
    i18n.global.locale.value,
    date.toDateString() === new Date().toDateString()
      ? { hour: 'numeric', minute: '2-digit' }
      : { month: 'short', day: 'numeric' },
  ).format(date)
}

export const ConversationSidebar = defineComponent({
  emits: ['reveal', 'openChat'],
  setup(_, { emit }) {
    const inbox = useInbox()
    const auth = useAuth()
    const preferences = usePreferences()
    const filter = ref('')
    const searchOpen = ref(false)
    const searchInput = ref<HTMLInputElement>()
    const searchButton = ref<HTMLButtonElement>()
    const visibleThreads = computed(() => {
      const query = filter.value.trim().toLowerCase()
      return inbox.threads.filter((thread) => `${titleFor(thread)} ${thread.preview}`.toLowerCase().includes(query))
    })
    async function openSearch() {
      if (matchMedia('(max-width: 680px)').matches) emit('reveal')
      else preferences.sidebarCollapsed = false
      searchOpen.value = true
      await nextTick()
      searchInput.value?.focus()
    }

    function closeSearch() {
      searchOpen.value = false
      filter.value = ''
      void nextTick(() => searchButton.value?.focus())
    }

    function openConversation(id: string | null) {
      inbox.navigate(id)
      emit('openChat')
    }

    function keyboardShortcut(event: KeyboardEvent) {
      if (
        event.isComposing ||
        document.querySelector('[role=dialog][data-state=open]') ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'k'
      )
        return
      event.preventDefault()
      void openSearch()
    }

    onMounted(() => window.addEventListener('keydown', keyboardShortcut))
    onUnmounted(() => window.removeEventListener('keydown', keyboardShortcut))

    return () => (
      <aside id="conversation-sidebar" class="sidebar" aria-label={t('conversations')}>
        <div class="sidebar-heading">
          <img class="brand-icon" src={inboxIcon} alt="" />
          <span class="brand">Codex Inbox</span>
        </div>
        <ScrollArea class="sidebar-scroll">
          <WorkspaceNavigation />
          <div class="sidebar-tools">
            <button class="new-button" disabled={!inbox.activeWorkspaceId} onClick={() => openConversation(null)}>
              <Plus size={16} /> {t('newConversation')}
            </button>
            <div class="navigator-heading">
              <h2>{t(inbox.showArchived ? 'archivedConversations' : 'conversations')}</h2>
              <div class="conversation-tools">
                <button
                  class="icon-button"
                  type="button"
                  aria-label={t('archivedConversations')}
                  title={t('archivedConversations')}
                  aria-pressed={inbox.showArchived}
                  disabled={!inbox.activeWorkspaceId}
                  onClick={() => inbox.setArchiveView(!inbox.showArchived)}
                >
                  <Archive size={15} aria-hidden="true" />
                </button>
                <button
                  ref={searchButton}
                  class="icon-button"
                  type="button"
                  aria-label={t('filterConversations')}
                  title={`${t('filterConversations')} (Ctrl/⌘+K)`}
                  aria-keyshortcuts="Control+K Meta+K"
                  aria-expanded={searchOpen.value}
                  aria-controls="conversation-filter"
                  onClick={() => (searchOpen.value ? closeSearch() : void openSearch())}
                >
                  <Search size={15} />
                </button>
              </div>
            </div>
            <Transition name="conversation-filter">
              <label id="conversation-filter" class="search" v-show={searchOpen.value}>
                <Search size={15} />
                <input
                  ref={searchInput}
                  aria-label={t('filterLoadedConversations')}
                  placeholder={t('filterConversations')}
                  value={filter.value}
                  onInput={(event) => (filter.value = (event.target as HTMLInputElement).value)}
                  onKeydown={(event) => {
                    if (event.key === 'Escape' && !event.isComposing) closeSearch()
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      document.querySelector<HTMLButtonElement>('.thread-list .thread')?.focus()
                    }
                  }}
                />
              </label>
            </Transition>
          </div>
          <nav class="thread-list" aria-label={t(inbox.showArchived ? 'archivedConversations' : 'recentConversations')}>
            {visibleThreads.value.map((thread) => (
              <div class="conversation-entry" key={thread.id}>
                <button
                  class={['thread', inbox.selectedId === thread.id && 'is-selected']}
                  aria-current={inbox.selectedId === thread.id ? 'page' : undefined}
                  onClick={() => openConversation(thread.id)}
                >
                  <span class="thread-icon">
                    <MessageCircle size={16} />
                  </span>
                  <span class="thread-copy">
                    <strong>{titleFor(thread)}</strong>
                    {thread.preview && thread.preview !== titleFor(thread) && <small>{thread.preview}</small>}
                  </span>
                  <time datetime={new Date(thread.updatedAt * 1000).toISOString()}>{formatDate(thread.updatedAt)}</time>
                </button>
                <ConversationActions thread={thread} />
              </div>
            ))}
            {inbox.activeWorkspaceId && !visibleThreads.value.length && (
              <p class="no-threads">
                {t(filter.value ? 'noMatchingConversations' : inbox.showArchived ? 'noArchivedConversations' : 'noConversations')}
              </p>
            )}
            {inbox.threadCursor && (
              <button class="quiet-button more-threads" onClick={() => void inbox.loadMore()}>
                {t('loadMore')} <ChevronDown size={15} />
              </button>
            )}
          </nav>
        </ScrollArea>
        <div class="sidebar-bottom">
          <div class="connection-label" role="status">
            {inbox.activeWorkspaceId && (
              <>
                <span class={['connection', inbox.connection]} />
                {{ online: t('connected'), offline: t('reconnecting'), connecting: t('connecting') }[inbox.connection]}
              </>
            )}
          </div>
          <AppearanceSettings />
          {auth.required && (
            <button
              class="icon-button"
              type="button"
              aria-label={t('signOut')}
              title={t('signOut')}
              disabled={auth.busy}
              onClick={async () => {
                await auth.signOut()
                if (auth.phase === 'ready' && auth.error) inbox.error = auth.error
              }}
            >
              <LogOut size={16} />
            </button>
          )}
        </div>
      </aside>
    )
  },
})
