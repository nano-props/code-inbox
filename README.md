# codex-inbox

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
INBOX_WORKSPACE=/absolute/path/to/project ./dist/codex-inbox
```

Open http://127.0.0.1:4310. Conversation history uses Codex's stored threads for the selected
workspace. Enter sends a message and Shift+Enter inserts a new line. Closing a tab leaves the
server and active replies running. Stopping the server with Ctrl+C or SIGTERM stops its
App Server child.

For development, run `INBOX_WORKSPACE=/absolute/path/to/project bun run dev` and open
http://127.0.0.1:5173. The development command runs both Vite and Hono.
To serve a frontend build with the source server, run `bun run build:web` and
then `bun run start`.

| Setting | Default |
| --- | --- |
| `INBOX_WORKSPACE` | Directory from which the server starts |
| `INBOX_PORT` | `4310` |
| `INBOX_HOST` | `127.0.0.1` |
| `INBOX_CODEX_BIN` | `codex` from PATH |
| `INBOX_USERNAME` | `inbox` when password authentication is enabled |
| `INBOX_PASSWORD` | Unset for local access. Required when listening on a network interface. |

For server use, place the app behind an HTTPS reverse proxy and preserve streaming responses
for `/api/events`. Use one instance per workspace or trusted user group. The Basic Auth login
grants access to the same backend Codex account and workspace. The UI supports text messages,
stopping replies, renaming conversations, and command/file change approvals.
