import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { openWorkspaces } from '#/server/workspaces/registry.ts'

test('corrupt registries are preserved and a valid empty registry stays empty', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'inbox-workspace-registry-'))
  const filename = join(temporary, 'workspaces.json')
  try {
    for (const contents of ['', '{', 'null']) {
      await writeFile(filename, contents)
      await expect(openWorkspaces(temporary, temporary, false)).rejects.toThrow('Invalid workspace registry: ' + filename)
      expect(await readFile(filename, 'utf8')).toBe(contents)
    }
    const duplicate = JSON.stringify([
      { id: 'same', path: resolve(temporary, 'first') },
      { id: 'same', path: resolve(temporary, 'second') },
    ])
    await writeFile(filename, duplicate)
    await expect(openWorkspaces(temporary, temporary, false)).rejects.toThrow('Duplicate workspace IDs in registry: ' + filename)
    expect(await readFile(filename, 'utf8')).toBe(duplicate)
    await writeFile(filename, '[]')
    const registry = await openWorkspaces(temporary, temporary, false)
    expect(registry.catalog().workspaces).toEqual([])
    expect(registry.catalog().defaultId).toBeNull()
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test('moving workspaces preserves workspace IDs and persists the order', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'inbox-workspace-order-'))
  const initial = resolve(temporary, 'initial')
  try {
    const registry = await openWorkspaces(temporary, initial, true)
    const first = registry.catalog().workspaces[0]
    const second = await registry.add(resolve(temporary, 'second'))
    const third = await registry.add(resolve(temporary, 'third'))
    expect(second.id).toMatch(/^[a-z0-9]{8}$/)
    expect(await registry.add(second.path)).toEqual(second)
    expect(await registry.move(third.id, 'first')).toBe(true)
    expect(await registry.move(first.id, 'last')).toBe(true)
    expect(await registry.move('missing', 'first')).toBe(false)
    expect((await openWorkspaces(temporary, initial, true)).catalog()).toEqual({
      workspaces: [third, second, first], defaultId: first.id,
    })
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test('workspace catalogs abbreviate paths within the server home directory', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'inbox-workspace-display-'))
  const home = homedir()
  try {
    const registry = await openWorkspaces(temporary, home, false)
    const nested = await registry.add(join(home, 'Developer', 'example'))
    const outside = await registry.add(join(`${home}-other`, 'example'))
    const reopened = await openWorkspaces(temporary, home, false)
    const catalog = reopened.catalog()
    expect(catalog.workspaces).toEqual([
      { id: catalog.defaultId, path: home, displayPath: '~' },
      { ...nested, displayPath: ['~', 'Developer', 'example'].join(sep) },
      outside,
    ])
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})
