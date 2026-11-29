import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

export function readSourceCommit(): string | null {
  const result = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: resolve(import.meta.dirname, '../..'),
    encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : null
}
