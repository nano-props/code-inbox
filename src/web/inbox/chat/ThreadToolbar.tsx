import { backendNames } from '#/shared/backends.ts'
import { t } from '#/web/i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import { ArrowLeft, Check, PanelLeft, PanelLeftClose, Pencil, RefreshCw, X } from '@lucide/vue'
import { useInbox } from '#/web/inbox/inbox-store.ts'
import { usePreferences } from '#/web/settings/preferences-store.ts'

export const ThreadToolbar = defineComponent({
  props: { starting: Boolean },
  emits: ['back'],
  setup(props, { emit }) {
    const inbox = useInbox()
    const preferences = usePreferences()
    const editing = ref(false)
    const name = ref('')
    const titleInput = ref<HTMLInputElement>()
    const renameButton = ref<HTMLButtonElement>()

    watch(
      () => inbox.navigation,
      () => (editing.value = false),
    )

    function finishRename() {
      editing.value = false
      void nextTick(() => renameButton.value?.focus())
    }

    function beginRename() {
      name.value = inbox.threadTitle
      editing.value = true
      void nextTick(() => titleInput.value?.select())
    }

    async function rename(event: Event) {
      event.preventDefault()
      const version = inbox.navigation
      if ((await inbox.renameThread(name.value.trim())) && version === inbox.navigation) finishRename()
    }

    const headingClass = 'chat-heading flex h-(--toolbar-height) flex-none items-center gap-[0.45rem] border-b border-b-line bg-raised px-[0.65rem]'
    return () => props.starting ? <header class={headingClass} aria-hidden="true" /> : (
      <header class={headingClass}>
        <button
          class="icon-button hidden items-center justify-center compact:flex"
          title={t('threads')}
          aria-label={t('backToThreads')}
          onClick={() => emit('back')}
        >
          <ArrowLeft size={18} />
        </button>
        <button
          class="icon-button compact:hidden"
          type="button"
          aria-controls="thread-sidebar"
          aria-expanded={!preferences.sidebarCollapsed}
          aria-label={preferences.sidebarCollapsed ? t('showSidebar') : t('hideSidebar')}
          title={preferences.sidebarCollapsed ? t('showSidebar') : t('hideSidebar')}
          onClick={() => (preferences.sidebarCollapsed = !preferences.sidebarCollapsed)}
        >
          {preferences.sidebarCollapsed ? <PanelLeft size={16} /> : <PanelLeftClose size={16} />}
        </button>
        <span class="h-[0.9rem] w-px flex-none bg-line compact:hidden" aria-hidden="true" />
        {editing.value ? (
          <form class="rename flex flex-1 min-w-0 items-center gap-[0.2rem]" onSubmit={rename}>
            <input
              ref={titleInput}
              class="w-[min(28rem,_100%)] min-w-0 py-[0.2rem] px-[0.45rem] border border-input-edge rounded-md bg-control text-ui compact:text-inbox-base"
              aria-label={t('threadTitle')}
              value={name.value}
              maxlength={120}
              onInput={(event) => (name.value = (event.target as HTMLInputElement).value)}
              onKeydown={(event) => {
                if (event.key === 'Escape' && !event.isComposing) finishRename()
              }}
            />
            <button class="icon-button" type="submit" aria-label={t('saveTitle')}>
              <Check size={18} />
            </button>
            <button class="icon-button" type="button" aria-label={t('cancelRename')} onClick={finishRename}>
              <X size={18} />
            </button>
          </form>
        ) : (
          <>
            {(!inbox.selectedThreadId || inbox.selectedThread) && <h1 class="truncate text-ui font-semibold" title={inbox.threadTitle}>{inbox.threadTitle}</h1>}
            {inbox.activeWorkspaceId && inbox.hasActiveBackend && <span class="shrink-0 text-inbox-xs text-muted">{backendNames[inbox.activeBackend]}</span>}
            {(inbox.active || inbox.canStop) && inbox.connection === 'online' && (
              <button
                class="icon-button"
                type="button"
                title={t('reconnect')}
                aria-label={t('reconnect')}
                onClick={inbox.reconnectEvents}
              >
                <RefreshCw size={16} />
              </button>
            )}
            {inbox.canArchive && !inbox.showArchived && inbox.selectedThreadId && inbox.selectedThread && (
              <button
                class="icon-button"
                ref={renameButton}
                title={t('renameThread')}
                aria-label={t('renameThread')}
                onClick={beginRename}
              >
                <Pencil size={16} />
              </button>
            )}
          </>
        )}
      </header>
    )
  },
})
