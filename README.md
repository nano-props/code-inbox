# Codex Inbox

A browser chat for Codex with a conversation list and message bubbles. The Hono server launches
one official Codex App Server through Execa and exchanges JSON-RPC messages over stdio.
The Vue frontend receives streaming replies and approval requests over server-sent events.

## Build and run

Build with Bun 1.4.2 or newer.

```sh
bun install
bun run build
```

This creates `dist/codex-inbox` (`dist/codex-inbox.exe` on Windows) for the build
machine's platform. The executable contains the Hono server and the Vue frontend.
Copy it to the server and run it directly. The server needs a recent Codex CLI
on PATH or at `INBOX_CODEX_BIN`. Sign in with `codex login` as the system user
that will run the app. Bun and the repository files are only needed to build it.

```sh
./dist/codex-inbox
```

Open http://127.0.0.1:4310. Use the Workspaces list in the sidebar to switch between directories.
Select its plus button to add an existing directory on the server. Each workspace displays its own Codex conversations.
The browser remembers the last selection, and one App Server handles all workspaces.
The first launch registers the working directory when no initial path is supplied.
Conversation links use `/workspaces/<workspace-id>/conversations/<thread-id>`.
Open or refresh a conversation link directly to return to that conversation after signing in.

The interface follows the browser language by default. Choose English, 简体中文, 日本語,
or 한국어 under **Settings → Language**. The preference is saved in the browser.

Enter sends a message and Shift+Enter inserts a new line. Closing a tab leaves the
server and active replies running. Stopping the server with Ctrl+C or SIGTERM stops its
App Server child.

For development, run `INBOX_WORKSPACE=/absolute/path/to/project bun run dev` and open
http://127.0.0.1:5173. The development command runs both Vite and Hono.
To serve a frontend build with the source server, run `bun run build:web` and
then `bun run start`.

| Setting | Default |
| --- | --- |
| `INBOX_WORKSPACE` | Optional initial workspace. Defaults to the startup directory on first launch. |
| `INBOX_DATA_DIR` | `~/.codex-inbox`. Stores `workspaces.json` and uploaded message attachments. |
| `INBOX_ATTACHMENT_STORAGE_MIB` | `1024`. Total attachment quota per server data directory, in MiB. |
| `INBOX_PORT` | `4310` |
| `INBOX_HOST` | `127.0.0.1` |
| `INBOX_CODEX_BIN` | `codex` from PATH |
| `INBOX_PASSWORD` | A random password generated at every startup when unset or empty. |

Use the workspace row menu to close a workspace. Codex Inbox remembers which workspaces are open,
even when the list is empty. Closing a workspace leaves its directory and Codex conversations intact.
The same menu can move a workspace to the top or bottom of the list. The server saves that order.

Sign in through the Codex Inbox login page. When `INBOX_PASSWORD` is unset or empty, the server
generates a new random password and prints it in the startup log. Set
`INBOX_PASSWORD` to reuse the same password across restarts. Configured passwords are never logged.
The browser stores a signed HttpOnly cookie for up to 24 hours. The server verifies the cookie
using the current password on every request. The cookie remains valid across restarts when
`INBOX_PASSWORD` stays the same. Signing out clears the cookie in that browser. A copy of the
cookie remains valid until it expires or the server password changes.
API clients can send `Authorization: Bearer <password>`. Basic authentication remains
compatible with existing clients and only checks the password.

For server use, place the app behind an HTTPS reverse proxy, forward `X-Forwarded-Proto`,
and preserve streaming responses for `/api/events`. An instance grants signed-in users
access to the same backend Codex account and workspace picker. The UI supports text messages,
stopping replies, renaming conversations, and command/file change approvals.
During a reply, the transcript shows elapsed time and the latest activity. Expand it to see plan
steps, tool activity, and reasoning summaries when Codex provides them.
Expand a command or file change to see the command text, working directory, or affected paths
reported by Codex.
Use a conversation's row menu to archive or permanently delete it. The archived conversations
view lets you read and restore archived threads. Permanent deletion includes spawned child threads.

To attach files, use the paperclip, drop files onto the composer, or paste a screenshot. Files are
sent with the message, with or without text. Each message accepts up to 5 files, 5 MiB per file and
12 MiB total. PNG, JPEG and WebP images are sent as image inputs. Codex reads other attachments
from their saved paths in `INBOX_DATA_DIR/uploads`, where files are kept for follow-up turns.
Inbox keeps these copies separately from conversation history, including after a conversation is deleted.
The quota includes existing and in-flight attachments, with a 4 KiB minimum per file and per batch
directory. When it fills up, text messages still work. To reclaim space, stop the server and remove
unneeded `batch-*` directories under `INBOX_DATA_DIR/uploads` before restarting. Threads that
refer to those files will lose access to their stored copies. Use one server instance per data directory.
