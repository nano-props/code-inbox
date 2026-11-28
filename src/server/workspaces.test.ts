import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { openWorkspaces } from './workspaces.ts'

test('moving workspaces preserves workspace IDs and persists the order', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'inbox-workspace-order-'))
  const initial = resolve(temporary, 'initial')
  try {
    const registry = await openWorkspaces(temporary, initial, true)
    const first = registry.catalog().workspaces[0]
    const second = await registry.add(resolve(temporary, 'second'))
    const third = await registry.add(resolve(temporary, 'third'))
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
