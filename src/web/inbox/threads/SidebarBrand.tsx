import inboxIcon from '#/web/inbox-icon.svg?no-inline'

export function SidebarBrand() {
  return (
    <div class="sidebar-heading">
      <img class="brand-icon" src={inboxIcon} alt="" />
      <span class="brand">Code Inbox</span>
    </div>
  )
}
