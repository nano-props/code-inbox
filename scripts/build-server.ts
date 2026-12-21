import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { readPackageMetadata, readSourceCommit } from '#/server/startup/build-info.ts'

const packageMetadata = await readPackageMetadata()
if (!packageMetadata.os.includes(process.platform)) throw new Error('Code Inbox requires Linux or macOS')

const root = resolve(import.meta.dirname, '..')
process.chdir(root)

const webIndex = await stat('dist/web/index.html').catch(() => null)
if (!webIndex?.isFile()) throw new Error('Build the frontend first with bun run build:web')

const executable = 'dist/code-inbox'
const result = await Bun.build({
  entrypoints: ['src/server/cli.ts'],
  root,
  define: {
    __BUILD_COMMIT__: JSON.stringify(readSourceCommit()),
    __BUILD_PACKAGE_METADATA__: JSON.stringify(packageMetadata),
  },
  compile: {
    aot: true,
    outfile: executable,
    assets: ['dist/web'],
    autoloadDotenv: false,
    autoloadBunfig: false,
  },
})

if (!result.success) throw new AggregateError(result.logs, 'code-inbox executable build failed')
for (const log of result.logs) console.warn(log)
console.log(`Built ${executable} with Bun AOT and embedded frontend assets`)
