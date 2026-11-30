import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { Hono } from 'hono'
import { AppError } from '#/shared/errors.ts'
import { workspaceFileRoutes } from '#/server/routes/workspace-files.ts'

function filesApp(path: string) {
  const app = new Hono()
  app.onError((error, c) => {
    if (error instanceof AppError) return c.json({ code: error.code }, error.status)
    throw error
  })
  app.route('/workspaces', workspaceFileRoutes((id) => id === 'workspace' ? { id, path } : undefined))
  return app
}

function post(app: Hono, action: string, path: string, id = 'workspace') {
  return app.request(`/workspaces/${id}/files/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  })
}

test('workspace file routes scope reads and deletion to the registered root', async () => {
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'inbox-files-')))
  const root = join(fixture, 'workspace')
  const outside = join(fixture, 'outside')
  try {
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(outside)
    await writeFile(join(root, '示例.txt'), 'hello workspace')
    await writeFile(join(root, 'ambiguous-\uFFFD.txt'), 'keep')
    await writeFile(join(root, '.git', 'config'), 'private git metadata')
    await writeFile(join(outside, 'private.txt'), 'outside the workspace')
    await symlink(outside, join(root, 'external-dir'))
    await symlink(join(outside, 'private.txt'), join(root, 'external-file'))
    await symlink(join(root, '.git', 'config'), join(root, 'git-link'))
    await symlink('示例.txt', join(root, 'internal-file'))

    const app = filesApp(root)
    const listed = await post(app, 'list', '')
    expect(listed.status).toBe(200)
    expect((await listed.json()).nodes.map((node: { name: string }) => node.name).sort())
      .toEqual(['external-dir', 'external-file', 'git-link', 'internal-file', '示例.txt'])
    expect((await post(app, 'list', '', 'missing')).status).toBe(404)
    expect((await post(app, 'delete', 'ambiguous-\uFFFD.txt')).status).toBe(400)

    for (const path of ['../outside/private.txt', '/outside/private.txt', 'external-dir/private.txt', 'external-file', 'git-link', '.git/config']) {
      expect((await post(app, 'preview', path)).status).toBe(400)
    }
    expect((await post(app, 'list', 'external-dir')).status).toBe(400)
    for (const path of ['../outside/private.txt', '/outside/private.txt', 'external-dir/private.txt', '.git/config']) {
      expect((await post(app, 'delete', path)).status).toBe(400)
    }
    expect(await readFile(join(outside, 'private.txt'), 'utf8')).toBe('outside the workspace')

    const preview = await post(app, 'preview', 'internal-file')
    expect(await preview.json()).toEqual({ text: 'hello workspace', truncated: false })
    const download = await app.request('/workspaces/workspace/files/download?' + new URLSearchParams({ path: '示例.txt' }))
    expect(download.headers.get('Content-Disposition')).toContain("filename*=UTF-8''%E7%A4%BA%E4%BE%8B.txt")
    expect(await download.text()).toBe('hello workspace')
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})

test('previews preserve UTF-8 text and stream images with matching extensions and signatures', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-image-preview-')))
  try {
    const app = filesApp(root)
    const images = [
      ['sample.PNG', 'image/png', '89504e470d0a1a0a'],
      ['sample.jpg', 'image/jpeg', 'ffd8ff'],
      ['sample.jpeg', 'image/jpeg', 'ffd8ff'],
      ['sample.gif', 'image/gif', '474946383961'],
      ['sample.webp', 'image/webp', '524946460000000057454250'],
    ] as const
    const payload = Buffer.alloc(300 * 1024)
    for (const [path, type, signature] of images) {
      const contents = Buffer.concat([Buffer.from(signature, 'hex'), payload])
      await writeFile(join(root, path), contents)
      const preview = await post(app, 'preview', path)
      expect(preview.status).toBe(200)
      expect(preview.headers.get('Content-Type')).toBe(type)
      expect(Buffer.from(await preview.arrayBuffer()).equals(contents)).toBe(true)
    }
    for (const [path, text] of [
      ['note.txt', 'GIF89a format, explained.\n'],
      ['note.gif', 'GIF89a format, explained.\n'],
      ['damaged.png', '这是普通文本。\n'],
      ['README', 'Text without an extension.'],
      ['sample.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ]) {
      await writeFile(join(root, path), text)
      expect(await (await post(app, 'preview', path)).json()).toEqual({ text, truncated: false })
    }
    await writeFile(join(root, 'binary.png'), Buffer.from([0, 0xff]))
    expect((await post(app, 'preview', 'binary.png')).status).toBe(400)

    const png = await readFile(join(root, 'sample.PNG'))
    await symlink('sample.PNG', join(root, 'latest'))
    const linkedImage = await post(app, 'preview', 'latest')
    expect(linkedImage.headers.get('Content-Type')).toBe('image/png')
    expect(Buffer.from(await linkedImage.arrayBuffer()).equals(png)).toBe(true)

    await symlink('README', join(root, 'note.png'))
    expect(await (await post(app, 'preview', 'note.png')).json()).toEqual({ text: 'Text without an extension.', truncated: false })

    const limit = 20 * 1024 * 1024
    const pngPath = join(root, 'large.png')
    await writeFile(pngPath, png)
    await truncate(pngPath, limit)
    const atLimit = await post(app, 'preview', 'large.png')
    expect(atLimit.status).toBe(200)
    expect((await atLimit.arrayBuffer()).byteLength).toBe(limit)

    await truncate(pngPath, limit + 1)
    const overLimit = await post(app, 'preview', 'large.png')
    expect(overLimit.status).toBe(413)
    expect(await overLimit.json()).toEqual({ code: 'workspaceFileImageTooLarge' })
    const download = await app.request('/workspaces/workspace/files/download?path=large.png')
    expect((await download.arrayBuffer()).byteLength).toBe(limit + 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Git files hide ignored paths and keep tracked paths visible', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-git-files-')))
  try {
    await execa('git', ['init', '--quiet', root])
    await mkdir(join(root, 'build'))
    await mkdir(join(root, 'cache'))
    await writeFile(join(root, '.gitignore'), 'build/\ncache/\n*.log\n')
    await writeFile(join(root, ':(draft).txt'), 'literal name')
    await writeFile(join(root, 'hidden.log'), 'ignored')
    await writeFile(join(root, 'build', 'artifact.txt'), 'ignored')
    await writeFile(join(root, 'cache', 'tracked.txt'), 'tracked')
    await writeFile(join(root, 'cache', 'ignored.txt'), 'ignored')
    await execa('git', ['-C', root, 'add', '-f', '--', 'cache/tracked.txt'])

    const app = filesApp(root)
    const listing = await post(app, 'list', '')
    const names: string[] = (await listing.json()).nodes.map((node: { name: string }) => node.name)
    expect(names[0]).toBe('cache')
    expect(names.sort()).toEqual(['.gitignore', ':(draft).txt', 'cache'])
    const nested = await post(app, 'list', 'cache')
    expect((await nested.json()).nodes.map((node: { name: string }) => node.name)).toEqual(['tracked.txt'])
    const nestedWorkspace = await post(filesApp(join(root, 'cache')), 'list', '')
    expect((await nestedWorkspace.json()).nodes.map((node: { name: string }) => node.name)).toEqual(['tracked.txt'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a submodule without its own worktree can still list local files', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-submodule-files-')))
  try {
    await execa('git', ['init', '--quiet', '--object-format=sha1', root])
    await execa('git', ['-C', root, 'update-index', '--add', '--cacheinfo',
      '160000,1111111111111111111111111111111111111111,module'])
    await mkdir(join(root, 'module'))
    await writeFile(join(root, 'module', 'note.txt'), 'local file')
    const listing = await post(filesApp(root), 'list', 'module')
    expect(listing.status).toBe(200)
    expect(await listing.json()).toEqual({
      nodes: [{ name: 'note.txt', path: 'module/note.txt', kind: 'file' }], truncated: false,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deletion removes a file or link directly and leaves directories alone', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-delete-files-')))
  try {
    await mkdir(join(root, 'folder'))
    await writeFile(join(root, 'folder', 'note.txt'), 'delete this')
    await writeFile(join(root, 'original.txt'), 'keep this')
    await symlink('original.txt', join(root, 'link.txt'))
    await symlink('missing.txt', join(root, 'broken-link.txt'))
    const app = filesApp(root)
    expect((await post(app, 'delete', 'folder')).status).toBe(400)
    for (const path of ['folder/note.txt', 'link.txt', 'broken-link.txt']) {
      expect(await (await post(app, 'delete', path)).json()).toEqual({ ok: true })
      expect((await post(app, 'delete', path)).status).toBe(404)
    }
    expect(await readFile(join(root, 'original.txt'), 'utf8')).toBe('keep this')
    expect(await readdir(join(root, 'folder'))).toEqual([])
    expect((await readdir(root)).sort()).toEqual(['folder', 'original.txt'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
