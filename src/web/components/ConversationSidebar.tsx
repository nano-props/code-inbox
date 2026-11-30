import { i18n, t } from '#/web/i18n/index.ts'
import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, Transition, watch } from 'vue'
import type { VNodeChild } from 'vue'
import { Archive, ChevronDown, MessageCircle, Plus, Search } from '@lucide/vue'
import { titleFor, useInbox } from '#/web/stores/inbox.ts'
import { usePreferences } from '#/web/stores/preferences.ts'
import { AppearanceSettings } from '#/web/components/AppearanceSettings.tsx'
import { ConversationActions } from '#/web/components/ConversationActions.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { SidebarBrand } from '#/web/components/SidebarBrand.tsx'
import { WorkspaceNavigation } from '#/web/components/WorkspaceNavigation.tsx'

function formatDate(timestamp: number) {
  const date = new Date(timestamp * 1000)
  return new Intl.DateTimeFormat(
    i18n.global.locale.value,
    date.toDateString() === new Date().toDateString()
      ? { hour: 'numeric', minute: '2-digit' }
      : { month: 'short', day: 'numeric' },
  ).format(date)
}

function focusedConversationId() {
  const focused = document.activeElement
  // Reka renders menus in a portal and associates them with their triggers.
  const triggerId = focused?.closest('.sidebar-action-menu')?.getAttribute('aria-labelledby')
  const owner = triggerId ? document.getElementById(triggerId) : focused
  return owner?.closest<HTMLElement>('[data-conversation-id]')?.dataset.conversationId
}

export const ConversationSidebar = defineComponent({
  props: { compact: Boolean, starting: Boolean },
  setup(props, { slots }) {
    const inbox = useInbox()
    const preferences = usePreferences()
    const filter = ref('')
    const searchOpen = ref(false)
    const searchInput = ref<HTMLInputElement>()
    const searchButton = ref<HTMLButtonElement>()
    const list = ref<HTMLElement>()
    const visibleThreads = computed(() => {
      const query = filter.value.trim().toLowerCase()
      return inbox.threads.filter((thread) => `${titleFor(thread)} ${thread.preview}`.toLowerCase().includes(query))
    })

    watch(visibleThreads, async (threads, previous) => {
      const focusedId = focusedConversationId()
      if (focusedId === undefined || threads.some((thread) => thread.id === focusedId)) return
      const index = previous.findIndex((thread) => thread.id === focusedId)
      if (index < 0) return

      const remaining = new Set(threads.map((thread) => thread.id))
      const neighbor = previous.find((thread, position) => position > index && remaining.has(thread.id))
        ?? previous.findLast((thread, position) => position < index && remaining.has(thread.id))
      const nextIndex = neighbor ? threads.findIndex((thread) => thread.id === neighbor.id) : 0

      await nextTick()
      if (document.activeElement !== document.body) return
      const target = list.value?.querySelectorAll<HTMLButtonElement>('.thread')[nextIndex] ?? searchButton.value
      target?.focus()
    })

    async function openSearch() {
      if (props.compact) await inbox.showConversationList()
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

    function keyboardShortcut(event: KeyboardEvent) {
      if (
        props.starting ||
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

    const renderSidebar = (content: VNodeChild) => (
      <aside id="conversation-sidebar" class="sidebar" aria-label={t('conversations')}>
        <SidebarBrand />
        {slots.default?.()}
        {content}
      </aside>
    )

    return () => renderSidebar(props.starting ? null : (
      <>
        <ScrollArea class="sidebar-scroll">
          <WorkspaceNavigation />
          <div class="sidebar-tools">
            <button class="new-button" disabled={!inbox.activeWorkspaceId} onClick={() => void inbox.newConversation()}>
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
                      list.value?.querySelector<HTMLButtonElement>('.thread')?.focus()
                    }
                  }}
                />
              </label>
            </Transition>
          </div>
          <nav
            ref={list}
            class="thread-list"
            aria-label={t(inbox.showArchived ? 'archivedConversations' : 'recentConversations')}
          >
            {visibleThreads.value.map((thread) => (
              <div class="sidebar-row" key={thread.id} data-conversation-id={thread.id}>
                <button
                  class={['thread', inbox.selectedId === thread.id && 'is-selected']}
                  aria-current={inbox.selectedId === thread.id ? 'page' : undefined}
                  onClick={() => void inbox.openConversation(thread.id)}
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
            {!props.compact && inbox.threadsPhase === 'loading' && !inbox.threads.length && <LoadStatus />}
            {inbox.threadsPhase === 'error' && <LoadStatus error={inbox.threadsError} retry={inbox.refreshList} />}
            {inbox.threadsPhase === 'ready' && !visibleThreads.value.length && (
              <p class="no-threads">
                {t(filter.value ? 'noMatchingConversations' : inbox.showArchived ? 'noArchivedConversations' : 'noConversations')}
              </p>
            )}
            {inbox.threadCursor && (
              <button class="quiet-button more-threads" disabled={inbox.loadingMore} onClick={() => void inbox.loadMore()}>
                {t(inbox.loadingMore ? 'loading' : 'loadMore')} <ChevronDown size={15} />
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
        </div>
      </>
    ))
  },
})
