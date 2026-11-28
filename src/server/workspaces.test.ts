import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
