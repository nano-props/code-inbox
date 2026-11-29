import { parseArgs } from 'node:util'
import { readPackageMetadata, readSourceCommit } from '#/server/build-info.ts'

declare const __BUILD_COMMIT__: string | null

const help = `Usage: code-inbox <command> [options]

Commands:
  serve           Start the server

Options:
  -h, --help      Show help (use code-inbox serve --help for server options)
  -v, --version   Print the version and build hash`

const serveHelp = `Usage: code-inbox serve [options]

Options (override the corresponding environment variable):
  --host <host>        Bind address (INBOX_HOST, default: 127.0.0.1)
  --port <port>        Listen port (INBOX_PORT, default: 4310)
  --workspace <path>   Initial workspace (INBOX_WORKSPACE, default: current directory)
  --data-dir <path>    Server data directory (INBOX_DATA_DIR, default: ~/.code-inbox)
  -h, --help           Show this help

Additional environment variables:
  INBOX_PASSWORD                 Login password (default: stored in the data directory)
  INBOX_CODEX_BIN                Codex executable (default: codex on PATH)
  INBOX_ATTACHMENT_STORAGE_MIB   Total attachment quota in MiB (default: 1024)`

async function runCli([command, ...args]: string[]) {
  if (command === undefined || (args.length === 0 && (command === '-h' || command === '--help'))) {
    console.log(help)
    return
  }
  if (args.length === 0 && (command === '-v' || command === '--version')) {
    const { version } = await readPackageMetadata()
    const commit = typeof __BUILD_COMMIT__ === 'undefined' ? readSourceCommit() : __BUILD_COMMIT__
    console.log(commit ? `${version} (${commit})` : version)
    return
  }
  if (command !== 'serve') throw new Error(`Unknown command or option: ${command}. Run code-inbox --help for usage.`)

  const { values } = parseArgs({
    args,
    options: {
      help: { type: 'boolean', short: 'h' },
      host: { type: 'string' },
      port: { type: 'string' },
      workspace: { type: 'string' },
      'data-dir': { type: 'string' },
    },
  })
  if (values.help) {
    console.log(serveHelp)
    return
  }

  const { os } = await readPackageMetadata()
  if (!os.includes(process.platform)) throw new Error('Code Inbox requires Linux or macOS')

  for (const [option, variable] of [
    ['host', 'INBOX_HOST'],
    ['port', 'INBOX_PORT'],
    ['workspace', 'INBOX_WORKSPACE'],
    ['data-dir', 'INBOX_DATA_DIR'],
  ] as const) {
    const value = values[option]
    if (value === '') throw new Error(`Option --${option} requires a non-empty value`)
    if (value !== undefined) process.env[variable] = value
  }

  await import('#/server/main.ts')
}

try {
  await runCli(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
