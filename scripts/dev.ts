import { execa } from 'execa'

const options = { stdio: 'inherit', reject: false, forceKillAfterDelay: 6000 } as const
const server = execa(process.execPath, ['src/server/cli.ts', 'serve'], options)
const web = execa(process.execPath, ['node_modules/vite/bin/vite.js'], options)
let stopping = false

function stop() {
  if (stopping) return
  stopping = true
  server.kill('SIGTERM')
  web.kill('SIGTERM')
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)
const first = await Promise.race([server, web])
if (!stopping && first.failed) process.exitCode = first.exitCode || 1
stop()
await Promise.all([server, web])
