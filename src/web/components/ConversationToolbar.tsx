import { t } from '#/web/i18n/index.ts'
import { defineComponent, nextTick, ref, watch } from 'vue'
import { ArrowLeft, Check, PanelLeft, PanelLeftClose, Pencil, X } from '@lucide/vue'
import { useInbox } from '#/web/stores/inbox.ts'
import { usePreferences } from '#/web/stores/preferences.ts'

export const ConversationToolbar = defineComponent({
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
      if ((await inbox.rename(name.value.trim())) && version === inbox.navigation) finishRename()
    }

    return () => props.starting ? <header class="chat-heading" aria-hidden="true" /> : (
      <header class="chat-heading">
        <button
          class="icon-button mobile-back"
          title={t('conversations')}
          aria-label={t('backToConversations')}
          onClick={() => emit('back')}
        >
          <ArrowLeft size={18} />
        </button>
        <button
          class="icon-button sidebar-toggle"
          type="button"
          aria-controls="conversation-sidebar"
          aria-expanded={!preferences.sidebarCollapsed}
          aria-label={preferences.sidebarCollapsed ? t('showSidebar') : t('hideSidebar')}
          title={preferences.sidebarCollapsed ? t('showSidebar') : t('hideSidebar')}
          onClick={() => (preferences.sidebarCollapsed = !preferences.sidebarCollapsed)}
        >
          {preferences.sidebarCollapsed ? <PanelLeft size={16} /> : <PanelLeftClose size={16} />}
        </button>
        <span class="toolbar-divider" aria-hidden="true" />
        {editing.value ? (
          <form class="rename" onSubmit={rename}>
            <input
              ref={titleInput}
              class="rename-input"
              aria-label={t('conversationTitle')}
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
            {(!inbox.selectedId || inbox.selected) && <h1 title={inbox.threadTitle}>{inbox.threadTitle}</h1>}
            {!inbox.showArchived && inbox.selectedId && inbox.selected && (
              <button
                class="icon-button"
                ref={renameButton}
                title={t('renameConversation')}
                aria-label={t('renameConversation')}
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
