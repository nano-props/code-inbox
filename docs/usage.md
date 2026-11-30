# Using Code Inbox

## Workspaces and language

Use the Workspaces list in the sidebar to switch between directories.
Select its plus button to add an existing directory on the server. Each workspace displays its own Codex conversations.
The browser remembers the last selection, and one App Server handles all workspaces.
The first launch registers the working directory when no initial path is supplied.
Conversation links use `/workspaces/<workspace-id>/threads/<thread-id>`.
Open or refresh a conversation link directly to return to that conversation after signing in.

The interface follows the browser language by default. Choose English, 简体中文, 日本語,
or 한국어 under **Settings → Language**. The preference is saved in the browser.

Use the workspace row menu to close a workspace. Code Inbox remembers which workspaces are open,
even when the list is empty. Closing a workspace leaves its directory and Codex conversations intact.
The same menu can move a workspace to the top or bottom of the list. The server saves that order.

## Files

Choose **Files** from a workspace menu to browse that workspace and preview a file.
Refreshing the browser restores an open file dialog and reloads the file being previewed.
The browser remembers expanded folders, selection, scrolling, and the preview path per workspace.
Closing the preview clears that path. Closing the dialog keeps it closed on refresh.

## Conversations

You can send messages, stop replies, rename conversations, and respond to command and file change approval requests.
During a reply, the transcript shows elapsed time and the latest activity. Expand it to see plan
steps, tool activity, and reasoning summaries when Codex provides them.
Expand a command or file change to see the command text, working directory, or affected paths
reported by Codex.
Use a conversation's row menu to archive or permanently delete it. The archived conversations
view at `/workspaces/<workspace-id>/archive` lets you read and restore archived threads.
Archived conversation links use `/workspaces/<workspace-id>/archive/threads/<thread-id>`.
Opening a conversation link after it has been archived or restored updates the address to match.
Permanent deletion includes spawned child threads.

Enter sends a message and Shift+Enter inserts a new line. Closing a tab leaves the
server and active replies running.

## Attachments

To attach files, use the paperclip, drop files onto the composer, or paste a screenshot. Files are
sent with the message, with or without text. Each message accepts up to 5 files, 5 MiB per file and
12 MiB total. PNG, JPEG and WebP images are sent as image inputs. Codex reads other attachments
from their saved paths in `INBOX_DATA_DIR/uploads`, where files are kept for follow-up turns.
Inbox keeps these copies separately from conversation history, including after a conversation is deleted.
