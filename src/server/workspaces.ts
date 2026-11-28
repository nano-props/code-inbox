import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Workspace } from '../shared/chat.ts'

export async function workspacePath(input: string) {
  const expanded = input.startsWith('~/') ? join(homedir(), input.slice(2)) : input
  const path = await realpath(expanded)
  if (!(await stat(path)).isDirectory()) throw new Error('Workspace must be a directory')
  return path
}

export async function openWorkspaces(dataDir: string, initialPath: string, pinInitial: boolean) {
  const filename = join(dataDir, 'workspaces.json')
  const data = await readFile(filename, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  const entries: Workspace[] = data ? JSON.parse(data) : []
  if (
    !Array.isArray(entries) ||
    entries.some(
      (entry) => !entry || typeof entry.id !== 'string' || typeof entry.path !== 'string' || !isAbsolute(entry.path),
    )
  ) {
    throw new Error('Invalid workspace registry: ' + filename)
  }

  let queue = Promise.resolve()

  function add(path: string): Promise<Workspace> {
    const result = queue.then(async () => {
      const existing = entries.find((entry) => entry.path === path)
      if (existing) return existing

      const workspace = { id: randomUUID(), path }
      await mkdir(dataDir, { recursive: true, mode: 0o700 })
      const temp = filename + '.' + randomUUID()
      try {
        await writeFile(temp, JSON.stringify([...entries, workspace], null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temp, filename)
      } finally {
        await rm(temp, { force: true })
      }
      entries.push(workspace)
      return workspace
    })
    queue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  const defaultWorkspace = pinInitial || !entries.length ? await add(initialPath) : entries[0]
  return {
    defaultWorkspace,
    list: () => [...entries],
    get: (id: string | undefined) => (id ? entries.find((entry) => entry.id === id) : defaultWorkspace),
    add,
  }
}
