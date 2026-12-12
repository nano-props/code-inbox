import inboxIcon from '#/web/inbox-icon.svg?no-inline'

export function SidebarBrand() {
  return (
    <div class="pane-header">
      <img class="brand-icon" src={inboxIcon} alt="" />
      <span class="text-ui font-semibold">Code Inbox</span>
    </div>
  )
}
