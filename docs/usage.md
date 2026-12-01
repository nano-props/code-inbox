# Using Code Inbox

## Workspaces and language

Use the Workspaces list in the sidebar to switch between directories.
Select its plus button to add an existing directory on the server. Use **… → Details → Agent** on a workspace row to
choose Codex, OpenCode, or Devin for that workspace. Agents whose CLI is missing on the server are marked
**Not installed** in the selector. Each Agent shows its own sessions for
the selected workspace. **New thread** uses the current Agent. The browser saves your Agent choice
per workspace and keeps that preference when an installed Agent takes over temporarily. It also
remembers the last opened thread per Agent and workspace.

The first launch registers the working directory when no initial path is supplied. The thread list
is at `/workspaces/<workspace-id>/agents/<backend>/threads`. Thread links append the thread ID.
Open or refresh a thread link directly to return to that workspace and Agent after signing in.

The interface follows the browser language by default. Choose English, 简体中文, 日本語,
or 한국어 under **Settings → Language**. The preference is saved in the browser.

Use the workspace row menu to close a workspace. Code Inbox remembers which workspaces are open,
even when the list is empty. Closing a workspace leaves its directory and Agent sessions intact.
The same menu can move a workspace to the top or bottom of the list. The server saves that order.

## Files

Choose **Files** from a workspace menu to browse that workspace and preview a file.
Refreshing the browser restores an open file dialog and reloads the file being previewed.
The browser remembers expanded folders, selection, scrolling, and the preview path per workspace.
Closing the preview clears that path. Closing the dialog keeps it closed on refresh.

## Threads

You can send messages, stop replies, and respond to approval requests. The transcript displays the
plan, tool activity, and reasoning information supplied by the Agent. When an Agent supplies a
model catalog, the model menu shows the available choices for the current workspace or session.
ACP permissions follow the Agent's configuration. The approval card shows each option the Agent
offers, including choices that apply beyond the current request.
When an ACP Agent can replay history, Code Inbox refreshes the transcript after a reply ends.
The refreshed transcript shows what the Agent saved. A cancelled reply may disappear if the
Agent omitted it from history.

Open a draft at `/workspaces/<workspace-id>/agents/<backend>/draft` and send the first message to
create a thread. Codex supports renaming, archiving, and deleting threads. Read or restore archived
Codex threads at `/workspaces/<workspace-id>/agents/codex/archived-threads`. Opening a Codex thread
after it has been archived or restored updates the address to match. For ACP, the thread menu offers
deletion when the Agent advertises support.
If an ACP Agent cannot list its saved sessions, Code Inbox shows the recent threads started in
the current Agent process. An Agent that can list saved sessions but cannot load them shows
those threads as unavailable to open.

Enter sends a message and Shift+Enter inserts a new line. Closing a tab leaves the
server and active replies running.

## Attachments

To attach files, use the paperclip, drop files onto the composer, or paste a screenshot. Files are
sent with the message, with or without text. Each message accepts up to 5 files, 5 MiB per file and
12 MiB total. Agents that support image prompts receive PNG, JPEG, and WebP images as image inputs.
Agents can read other attachments from their saved paths in `INBOX_DATA_DIR/uploads`, where files
are kept for follow-up turns.
Inbox keeps these copies separately from thread history, including after a thread is deleted.
