# Codex Inbox

A browser chat for Codex with workspace switching, conversation history, and streaming replies.

## Build and run

Build with Bun 1.4.2 or newer. On the machine running Inbox, install a recent Codex CLI,
make it available on PATH or via `INBOX_CODEX_BIN`, and run `codex login` as the user who will run Inbox.

```sh
bun install
bun run build
./dist/codex-inbox
```

On Windows, use `dist/codex-inbox.exe`. Open `http://127.0.0.1:4310` and sign in with
`INBOX_PASSWORD` or the generated password printed at startup when that variable is empty or unset.

## Develop

```sh
bun run dev
```

Open `http://127.0.0.1:5173`.

See the [user guide](docs/usage.md) and [server guide](docs/server.md).
