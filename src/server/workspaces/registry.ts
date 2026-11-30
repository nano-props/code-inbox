import { randomInt, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { Workspace, WorkspaceOrderEdge } from '#/shared/workspaces.ts'

const workspaceIdLength = 8

export async function workspacePath(input: string) {
  const expanded = input.startsWith('~/') ? join(homedir(), input.slice(2)) : input
  const path = await realpath(expanded)
  if (!(await stat(path)).isDirectory()) throw new Error('Workspace must be a directory')
  return path
}

export async function openWorkspaces(dataDir: string, initialPath: string, pinInitial: boolean) {
  const home = homedir()
  const filename = join(dataDir, 'workspaces.json')
  const data = await readFile(filename, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  let entries: Workspace[]
  try {
    entries = data === null ? [] : JSON.parse(data)
  } catch (cause) {
    throw new Error('Invalid workspace registry: ' + filename, { cause })
  }
  if (
    !Array.isArray(entries) ||
    entries.some(
      (entry) => !entry || typeof entry.id !== 'string' || typeof entry.path !== 'string' || !isAbsolute(entry.path),
    )
  ) {
    throw new Error('Invalid workspace registry: ' + filename)
  }
  if (new Set(entries.map(({ id }) => id)).size !== entries.length) {
    throw new Error('Duplicate workspace IDs in registry: ' + filename)
  }

  let queue = Promise.resolve()

  function enqueue<T>(change: () => Promise<T>) {
    const result = queue.then(change)
    queue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  async function save(next: Workspace[]) {
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    const temp = filename + '.' + randomUUID()
    try {
      await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(temp, filename)
    } finally {
      await rm(temp, { force: true })
    }
    entries = next
  }

  function add(path: string) {
    return enqueue(async () => {
      const existing = entries.find((entry) => entry.path === path)
      if (existing) return existing

      let id: string
      do {
        id = randomInt(36 ** workspaceIdLength).toString(36).padStart(workspaceIdLength, '0')
      } while (entries.some((entry) => entry.id === id))
      const workspace = { id, path }
      await save([...entries, workspace])
      return workspace
    })
  }

  function remove(id: string) {
    return enqueue(async () => {
      const remaining = entries.filter((entry) => entry.id !== id)
      if (remaining.length !== entries.length) await save(remaining)
    })
  }

  function move(id: string, edge: WorkspaceOrderEdge) {
    return enqueue(async () => {
      const index = entries.findIndex((entry) => entry.id === id)
      if (index === -1) return false
      if (index === (edge === 'first' ? 0 : entries.length - 1)) return true
      const next = [...entries]
      const [entry] = next.splice(index, 1)
      if (edge === 'first') next.unshift(entry)
      else next.push(entry)
      await save(next)
      return true
    })
  }

  function defaultWorkspace() {
    return (pinInitial ? entries.find((entry) => entry.path === initialPath) : undefined) ?? entries[0]
  }

  function catalog() {
    const workspaces = entries.map(({ id, path }) => {
      const fromHome = relative(home, path)
      if (isAbsolute(fromHome) || fromHome === '..' || fromHome.startsWith(`..${sep}`)) return { id, path }
      return { id, path, displayPath: fromHome ? `~${sep}${fromHome}` : '~' }
    })
    return { workspaces, defaultId: defaultWorkspace()?.id ?? null }
  }

  if (data === null) await add(initialPath)
  return {
    catalog,
    get: (id: string | undefined) => (id ? entries.find((entry) => entry.id === id) : defaultWorkspace()),
    add,
    remove,
    move,
  }
}
