import { t } from '#/web/i18n/index.ts'
import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, Transition, watch } from 'vue'
import type { VNodeChild } from 'vue'
import { Archive, ChevronDown, LoaderCircle, MessageCircle, Plus, Search } from '@lucide/vue'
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
  props: { compact: Boolean, starting: Boolean, listOnly: Boolean },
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

    watch(() => inbox.activeBackend, () => { filter.value = '' })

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
      <aside id="thread-sidebar" class="sidebar flex flex-col min-w-0 min-h-0 flex-none w-(--sidebar-width) bg-navigation" aria-label={t('threads')}>
        <SidebarBrand />
        {slots.default?.()}
        {content}
      </aside>
    )

    return () => renderSidebar(props.starting ? null : (
      <>
        <ScrollArea class="sidebar-scroll flex-1">
          <WorkspaceNavigation />
          <div class="pt-2 px-[0.45rem] pb-[0.05rem]">
            <button class="new-button flex items-center gap-[0.55rem] w-full min-w-0 border border-transparent rounded-md text-left min-h-9 py-[0.3rem] px-[0.55rem] text-ui font-semibold" disabled={!inbox.activeWorkspaceId || !inbox.hasActiveBackend} onClick={() => void inbox.openDraft()}>
              <Plus class="text-accent-text" size={16} /> {t('newThread')}
            </button>
            <div class="navigator-heading">
              <h2>{t(inbox.showArchived ? 'archivedThreads' : 'threads')}</h2>
              <div class="flex gap-[0.1rem]">
                {inbox.canArchive && <button
                  class="icon-button aria-pressed:[&:not(:hover:enabled)]:bg-accent-selection aria-pressed:[&:not(:hover:enabled)]:text-accent-text"
                  type="button"
                  aria-label={t('archivedThreads')}
                  title={t('archivedThreads')}
                  aria-pressed={inbox.showArchived}
                  disabled={!inbox.activeWorkspaceId}
                  onClick={() => inbox.setArchiveView(!inbox.showArchived)}
                >
                  <Archive size={15} aria-hidden="true" />
                </button>}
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
              <label id="thread-filter" class="search flex items-center gap-[0.45rem] mx-[0.15rem] mb-[0.35rem] px-2 min-h-8 border border-input-edge rounded-md bg-control text-muted" v-show={searchOpen.value}>
                <Search class="flex-none" size={15} />
                <input
                  ref={searchInput}
                  class="w-full min-w-0 text-ui text-ink compact:text-inbox-base"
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
            class="thread-list pt-[0.1rem] px-[0.45rem] pb-[0.55rem]"
            aria-label={t(inbox.showArchived ? 'archivedThreads' : 'recentThreads')}
          >
            {visibleThreads.value.map((thread) => (
              <div class="sidebar-row" key={thread.backend + '/' + thread.id} data-thread-id={thread.id}>
                <button
                  class={['thread flex items-center gap-[0.55rem] w-full min-w-0 border border-transparent rounded-md text-left transition-[background-color] duration-100 ease-[ease-out] py-[0.3rem] px-[0.55rem] min-h-[2.15rem] compact:min-h-[2.55rem] disabled:opacity-60', inbox.selectedThreadId === thread.id && 'is-selected']}
                  aria-current={inbox.selectedThreadId === thread.id ? 'page' : undefined}
                  title={thread.canOpen === false ? t('cannotOpenSavedThread') : undefined}
                  disabled={thread.canOpen === false}
                  onClick={() => void inbox.openThread(thread.id)}
                >
                  <span class="thread-icon grid place-items-center flex-none text-muted w-4">
                    <MessageCircle size={16} />
                  </span>
                  <span class="grid flex-1 min-w-0">
                    <strong class="truncate text-ui font-semibold">{threadTitleFor(thread)}</strong>
                    {thread.preview && thread.preview !== threadTitleFor(thread) && <small class="truncate text-inbox-xs text-muted">{thread.preview}</small>}
                  </span>
                </button>
                {(inbox.canArchive || inbox.canDelete) && <ThreadActions thread={thread} />}
              </div>
            ))}
            {!props.compact && inbox.threadsPhase === 'loading' && !inbox.threads.length && <LoadStatus />}
            {props.listOnly && inbox.activeWorkspaceId && !inbox.hasActiveBackend && (
              <p class="py-[0.55rem] px-[0.6rem] text-muted text-inbox-sm">{t('noAgentsInstalled')}</p>
            )}
            {inbox.threadsError && <LoadStatus error={inbox.threadsError} retry={inbox.retryThreadList} />}
            {!inbox.canList && <p class="py-[0.55rem] px-[0.6rem] text-muted text-inbox-sm">{t('localThreadsOnly')}</p>}
            {inbox.threadsPhase === 'ready' && !inbox.threadsError && !visibleThreads.value.length && (inbox.canList || filter.value) && (
              <p class="py-[0.55rem] px-[0.6rem] text-muted text-inbox-sm">
                {t(filter.value ? 'noMatchingThreads' : inbox.showArchived ? 'noArchivedThreads' : 'noThreads')}
              </p>
            )}
            {inbox.threadCursor && !inbox.threadsError && (
              <button class="quiet-button m-[0.4rem]" disabled={inbox.loadingMoreThreads} aria-busy={inbox.loadingMoreThreads || undefined} onClick={() => void inbox.loadMoreThreads()}>
                {t('loadMore')}
                {inbox.loadingMoreThreads
                  ? <LoaderCircle class="flex-none motion-safe:animate-spin" size={15} aria-hidden="true" />
                  : <ChevronDown size={15} aria-hidden="true" />}
              </button>
            )}
          </nav>
        </ScrollArea>
        <div class="flex items-center gap-[0.45rem] min-h-(--toolbar-height) border-t border-t-line py-[0.2rem] pr-[0.55rem] pl-[0.65rem]">
          <div class="flex flex-1 items-center gap-[0.35rem] min-w-0 text-muted text-inbox-sm" role={props.listOnly ? 'status' : undefined}>
            {inbox.activeWorkspaceId && inbox.hasActiveBackend && (
              <>
                <span class={['ms-[0.1rem] me-[0.15rem] size-[0.45rem] flex-none rounded-[50%]', inbox.connection === 'online' ? 'bg-success-text' : 'bg-warning-text']} />
                {{ online: t('connected'), offline: t('liveDisconnected'), connecting: t('connecting'), reconnecting: t('connecting') }[inbox.connection]}
              </>
            )}
          </div>
          {props.listOnly && (inbox.connection === 'offline' || inbox.connection === 'reconnecting') && (
            <button
              class="quiet-button"
              type="button"
              aria-disabled={inbox.connection === 'reconnecting' || undefined}
              aria-busy={inbox.connection === 'reconnecting' || undefined}
              onClick={inbox.reconnectEvents}
            >{t('reconnect')}</button>
          )}
          <SettingsDialog />
        </div>
      </>
    ))
  },
})
