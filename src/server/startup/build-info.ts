import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import type { BuildInfo } from '#/shared/build-info.ts'

interface PackageMetadata {
  version: string
  os: string[]
}

declare const __BUILD_PACKAGE_METADATA__: PackageMetadata
declare const __BUILD_COMMIT__: string | null

export async function readPackageMetadata(): Promise<PackageMetadata> {
  if (typeof __BUILD_PACKAGE_METADATA__ !== 'undefined') return __BUILD_PACKAGE_METADATA__

  const metadata = await Bun.file(new URL('../../../package.json', import.meta.url)).json()
  const { version, os } = metadata ?? {}
  if (typeof version !== 'string' || !Array.isArray(os) || !os.every((platform) => typeof platform === 'string')) {
    throw new Error('package.json must contain a version string and an os array of strings')
  }
  return { version, os }
}

export function readSourceCommit(): string | null {
  const gitDir = resolve(import.meta.dirname, '../../../.git')
  const result = spawnSync('git', ['--git-dir', gitDir, 'rev-parse', '--short', 'HEAD'], {
    encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : null
}

export async function getBuildInfo(): Promise<BuildInfo> {
  const { version } = await readPackageMetadata()
  const commit = typeof __BUILD_COMMIT__ === 'undefined' ? readSourceCommit() : __BUILD_COMMIT__
  return { version, commit }
}
