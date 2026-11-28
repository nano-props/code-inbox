import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)

const webIndex = await stat('dist/web/index.html').catch(() => null)
if (!webIndex?.isFile()) throw new Error('Build the frontend first with bun run build:web')

const executable = process.platform === 'win32' ? 'dist/codex-inbox.exe' : 'dist/codex-inbox'
const result = await Bun.build({
  entrypoints: ['src/server/main.ts'],
  target: 'bun',
  minify: true,
  compile: {
    outfile: executable,
    assets: ['dist/web'],
    autoloadDotenv: false,
    autoloadBunfig: false,
  },
})

if (!result.success) throw new AggregateError(result.logs, 'codex-inbox executable build failed')
console.log(`Built ${executable} with embedded frontend assets`)
