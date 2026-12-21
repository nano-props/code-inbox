# Running the server

## Runtime

The server supports modern Linux and macOS. Use Bun 1.5.0 or newer to build or run from source. `bun run build` uses Bun AOT compilation to create `dist/code-inbox` for the build machine’s platform. The standalone binary includes the Bun runtime, Hono server, and Vue frontend. Copy it to a directory on the server’s PATH and run `code-inbox serve`.

`./serve.sh` builds and launches the binary. The script forwards arguments to `code-inbox serve` and uses the directory you run it from as the default workspace on first launch.

Code Inbox starts each Agent on demand and reuses its process across workspaces. Codex uses
`codex app-server`. OpenCode and Devin use `opencode acp` and `devin acp` over stdio.
Each Agent supplies its own session list and history. Stopping Code Inbox also stops its Agent
processes. Install and sign in to the CLIs you want to use on the server.

Codex history requires App Server support for `thread/turns/list`. Delivery recovery uses
`clientUserMessageId` and the returned `clientId` from the current App Server protocol.
ACP history uses `session/list` and `session/load` when advertised by the Agent.

To serve a frontend build with the source server, run `bun run build:web` and then `bun run start`.
`bun run dev` starts Vite and Hono. Set `INBOX_WORKSPACE` before running it to choose an initial workspace.

## Configuration

Run `code-inbox serve --help` to see the available flags. `--host`, `--port`, `--workspace`, and `--data-dir` override their corresponding environment variables.

```sh
code-inbox serve --port 4320 --workspace /path/to/project
```

| Setting | Default |
| --- | --- |
| `INBOX_WORKSPACE` | Optional initial workspace. Defaults to the startup directory on first launch. |
| `INBOX_DATA_DIR` | `~/.code-inbox`. Stores `workspaces.json`, `password`, and uploaded message attachments. |
| `INBOX_ATTACHMENT_STORAGE_MIB` | `1024`. Total attachment quota per server data directory, in MiB. |
| `INBOX_PORT` | `4310` |
| `INBOX_HOST` | `127.0.0.1` |
| `INBOX_CODEX_BIN` | `codex` from PATH |
| `INBOX_OPENCODE_BIN` | `opencode` from PATH |
| `INBOX_DEVIN_BIN` | `devin` from PATH |
| `INBOX_PASSWORD` | The password stored in the data directory when unset or empty. |

## Authentication and HTTPS

Sign in through the Code Inbox login page. A nonempty `INBOX_PASSWORD` takes precedence over the
`password` file in the data directory. When the environment variable is unset or empty and the file
is missing, the server generates a random password, saves it with permissions `0600`, and prints
it in the startup log. Later starts reuse the saved password. Only newly generated passwords are logged.
The browser stores a signed HttpOnly cookie for up to 365 days after sign-in. The server
verifies the cookie using the current password on every request. The cookie remains valid across
restarts when the active password stays the same. Signing out clears the cookie in that browser.
A copy of the cookie remains valid until it expires or the server password changes.
API clients can send `Authorization: Bearer <password>`.
The browser checks `GET /api/session` and signs in or out with `POST /api/session/login`
and `POST /api/session/logout`. Successful responses include the boolean `signedIn`.

`GET /api/version` uses the same authentication and returns the running server’s package version
and short Git commit hash, for example `{"version":"0.2.1","commit":"abc1234"}`. The `commit` field
is `null` when the hash is unavailable. Standalone binaries embed the hash at build time.

For server use, place the app behind an HTTPS reverse proxy, forward `X-Forwarded-Proto`,
and preserve streaming responses for `/api/backends/<backend>/thread-events`. Signed-in users
share the workspace picker and the Agent accounts configured on the server.
Thread and model API requests include the workspace ID as the `workspace` query parameter.

## Attachment storage

The quota includes existing and in-flight attachments, with a 4 KiB minimum per file and per batch
directory. When it fills up, text messages still work. To reclaim space, stop the server and remove
unneeded `batch-*` directories under `INBOX_DATA_DIR/uploads` before restarting. Threads that
refer to those files will lose access to their stored copies. Use one server instance per data directory.

## Workspace file deletion

After confirmation, the file dialog permanently removes the entry at the displayed path in the workspace. Deleting a symbolic link removes the link itself.
