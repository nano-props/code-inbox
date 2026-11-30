import { t } from '#/web/i18n/index.ts'
import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, Transition, watch } from 'vue'
import type { VNodeChild } from 'vue'
import { Archive, ChevronDown, MessageCircle, Plus, Search } from '@lucide/vue'
import { threadTitleFor, useInbox } from '#/web/inbox/inbox-store.ts'
import { usePreferences } from '#/web/settings/preferences-store.ts'
import { SettingsDialog } from '#/web/settings/SettingsDialog.tsx'
import { ThreadActions } from '#/web/inbox/threads/ThreadActions.tsx'
import { LoadStatus } from '#/web/components/LoadStatus.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import { SidebarBrand } from '#/web/inbox/threads/SidebarBrand.tsx'
import { WorkspaceNavigation } from '#/web/inbox/workspaces/WorkspaceNavigation.tsx'

function focusedThreadId() {
  const focused = document.activeElement
  // Reka renders menus in a portal and associates them with their triggers.
  const triggerId = focused?.closest('.sidebar-action-menu')?.getAttribute('aria-labelledby')
  const owner = triggerId ? document.getElementById(triggerId) : focused
  return owner?.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId
}

export const ThreadSidebar = defineComponent({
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
      return inbox.threads.filter((thread) => `${threadTitleFor(thread)} ${thread.preview}`.toLowerCase().includes(query))
    })

    watch(visibleThreads, async (threads, previous) => {
      const focusedId = focusedThreadId()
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
      if (props.compact) await inbox.showThreadList()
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
      <aside id="thread-sidebar" class="sidebar" aria-label={t('threads')}>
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
            <button class="new-button" disabled={!inbox.activeWorkspaceId} onClick={() => void inbox.openDraft()}>
              <Plus size={16} /> {t('newThread')}
            </button>
            <div class="navigator-heading">
              <h2>{t(inbox.showArchived ? 'archivedThreads' : 'threads')}</h2>
              <div class="thread-tools">
                <button
                  class="icon-button"
                  type="button"
                  aria-label={t('archivedThreads')}
                  title={t('archivedThreads')}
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
                  aria-label={t('filterThreads')}
                  title={`${t('filterThreads')} (Ctrl/⌘+K)`}
                  aria-keyshortcuts="Control+K Meta+K"
                  aria-expanded={searchOpen.value}
                  aria-controls="thread-filter"
                  onClick={() => (searchOpen.value ? closeSearch() : void openSearch())}
                >
                  <Search size={15} />
                </button>
              </div>
            </div>
            <Transition name="thread-filter">
              <label id="thread-filter" class="search" v-show={searchOpen.value}>
                <Search size={15} />
                <input
                  ref={searchInput}
                  aria-label={t('filterLoadedThreads')}
                  placeholder={t('filterThreads')}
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
            aria-label={t(inbox.showArchived ? 'archivedThreads' : 'recentThreads')}
          >
            {visibleThreads.value.map((thread) => (
              <div class="sidebar-row" key={thread.id} data-thread-id={thread.id}>
                <button
                  class={['thread', inbox.selectedThreadId === thread.id && 'is-selected']}
                  aria-current={inbox.selectedThreadId === thread.id ? 'page' : undefined}
                  onClick={() => void inbox.openThread(thread.id)}
                >
                  <span class="thread-icon">
                    <MessageCircle size={16} />
                  </span>
                  <span class="thread-copy">
                    <strong>{threadTitleFor(thread)}</strong>
                    {thread.preview && thread.preview !== threadTitleFor(thread) && <small>{thread.preview}</small>}
                  </span>
                </button>
                <ThreadActions thread={thread} />
              </div>
            ))}
            {!props.compact && inbox.threadsPhase === 'loading' && !inbox.threads.length && <LoadStatus />}
            {inbox.threadsPhase === 'error' && <LoadStatus error={inbox.threadsError} retry={inbox.refreshThreadList} />}
            {inbox.threadsPhase === 'ready' && !visibleThreads.value.length && (
              <p class="no-threads">
                {t(filter.value ? 'noMatchingThreads' : inbox.showArchived ? 'noArchivedThreads' : 'noThreads')}
              </p>
            )}
            {inbox.threadCursor && (
              <button class="quiet-button more-threads" disabled={inbox.loadingMoreThreads} onClick={() => void inbox.loadMoreThreads()}>
                {t(inbox.loadingMoreThreads ? 'loading' : 'loadMore')} <ChevronDown size={15} />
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
          <SettingsDialog />
        </div>
      </>
    ))
  },
})
