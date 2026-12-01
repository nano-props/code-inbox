# Code Inbox

Codex, OpenCode, and Devin in your browser. Switch workspaces and pick up where you left off.

## Quick start

Code Inbox runs on Linux and macOS. Install Bun 1.4.5 or later and the agent CLI you want to use. Sign in on the server with
`codex login`, `opencode auth login`, or the Devin CLI sign-in flow.

```sh
bun install
./serve.sh
```

Open [http://127.0.0.1:4310](http://127.0.0.1:4310) and sign in with `INBOX_PASSWORD` if you set it, or read the saved password from `~/.code-inbox/password` by default. The server also prints a newly generated password in the startup log.

## Development

Run `bun run dev` and open [http://127.0.0.1:5173](http://127.0.0.1:5173).

[User guide](docs/usage.md) · [Server guide](docs/server.md)
