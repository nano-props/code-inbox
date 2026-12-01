import inboxIcon from '#/web/inbox-icon.svg?no-inline'

export function SidebarBrand() {
  return (
    <div class="flex flex-none items-center h-(--toolbar-height) gap-[0.45rem] border-b border-b-line px-[0.65rem]">
      <img class="brand-icon" src={inboxIcon} alt="" />
      <span class="text-ui font-semibold">Code Inbox</span>
    </div>
  )
}
