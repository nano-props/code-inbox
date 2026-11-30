# Using Code Inbox

## Workspaces and language

Use the Workspaces list in the sidebar to switch between directories.
Select its plus button to add an existing directory on the server. Each workspace displays its own Codex threads.
The browser remembers the last selection, and one App Server handles all workspaces.
The first launch registers the working directory when no initial path is supplied.
The thread list is at `/workspaces/<workspace-id>/threads`. Thread links append the thread ID.
Open or refresh a thread link directly to return to that thread after signing in.

The interface follows the browser language by default. Choose English, 简体中文, 日本語,
or 한국어 under **Settings → Language**. The preference is saved in the browser.

Use the workspace row menu to close a workspace. Code Inbox remembers which workspaces are open,
even when the list is empty. Closing a workspace leaves its directory and Codex threads intact.
The same menu can move a workspace to the top or bottom of the list. The server saves that order.

## Files

Choose **Files** from a workspace menu to browse that workspace and preview a file.
Refreshing the browser restores an open file dialog and reloads the file being previewed.
The browser remembers expanded folders, selection, scrolling, and the preview path per workspace.
Closing the preview clears that path. Closing the dialog keeps it closed on refresh.

## Threads

You can send messages, stop replies, rename threads, and respond to command and file change approval requests.
During a reply, the transcript shows elapsed time and the latest activity. Expand it to see plan
steps, tool activity, and reasoning summaries when Codex provides them.
Expand a command or file change to see the command text, working directory, or affected paths
reported by Codex.
Use a thread's row menu to archive or permanently delete it. Open a draft at
`/workspaces/<workspace-id>/draft` and send the first message to create a thread.
Read or restore archived threads at `/workspaces/<workspace-id>/archived-threads`.
Archived thread links append the thread ID.
Opening a thread link after it has been archived or restored updates the address to match.
Permanent deletion includes spawned child threads.

Enter sends a message and Shift+Enter inserts a new line. Closing a tab leaves the
server and active replies running.

## Attachments

To attach files, use the paperclip, drop files onto the composer, or paste a screenshot. Files are
sent with the message, with or without text. Each message accepts up to 5 files, 5 MiB per file and
12 MiB total. PNG, JPEG and WebP images are sent as image inputs. Codex reads other attachments
from their saved paths in `INBOX_DATA_DIR/uploads`, where files are kept for follow-up turns.
Inbox keeps these copies separately from thread history, including after a thread is deleted.
