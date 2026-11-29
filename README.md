# Code Inbox

A browser chat for Codex with workspace switching, conversation history, and streaming replies.

## Build and run

Code Inbox supports modern Linux and macOS. Build with Bun 1.4.5 or newer.
On the machine running Inbox, install a recent Codex CLI,
make it available on PATH or via `INBOX_CODEX_BIN`, and run `codex login` as the user who will run Inbox.

Run these commands to install dependencies, build, and start the server.

```sh
bun install
./serve.sh
```

To start an existing build, run `./dist/code-inbox serve`.
If the binary is on PATH, run `code-inbox serve`.
Use `code-inbox -h`, `code-inbox serve -h`, or `code-inbox --version` for command information.

Open `http://127.0.0.1:4310` and sign in with
`INBOX_PASSWORD` or the generated password printed at startup when that variable is empty or unset.

## Develop

```sh
bun run dev
```

Open `http://127.0.0.1:5173`.

See the [user guide](docs/usage.md) and [server guide](docs/server.md).
