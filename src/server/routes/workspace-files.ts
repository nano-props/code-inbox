import { constants } from 'node:fs'
import { lstat, open, opendir, realpath, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { Readable } from 'node:stream'
import { execa } from 'execa'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { getMimeType } from 'hono/utils/mime'
import { AppError } from '#/shared/errors.ts'
import type { Workspace } from '#/shared/workspaces.ts'
import type { WorkspaceFile, WorkspaceFileTextPreview } from '#/shared/workspace-files.ts'

const maxDirectoryEntries = 50_000
const maxTextPreviewBytes = 256 * 1024
const maxImagePreviewBytes = 20 * 1024 * 1024
const imageSignatureBytes = 12
const previewImageSignatures = new Map([
  ['image/gif', /^GIF8[79]a/],
  ['image/jpeg', /^\xff\xd8\xff/],
  ['image/png', /^\x89PNG\r\n\x1a\n/],
  ['image/webp', /^RIFF.{4}WEBP/s],
])
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
// Linux O_PATH keeps a parent descriptor without requiring read permission.
const linuxPathOnly = 0o10000000
// Darwin's open(2) flag rejects links in intermediate components too.
const darwinNoFollowAny = 0x20000000
const fileOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
// Keep any data left by earlier builds out of the file browser.
const legacyRecoveryDirectory = '.code-inbox-file-recovery'

function filePath(input: unknown, allowRoot = false) {
  if (input === '' && allowRoot) return input
  if (typeof input !== 'string' || !input.isWellFormed() || Buffer.byteLength(input) > 4096 || input.includes('\0') || input.includes('\uFFFD') ||
    !input.split('/').every((part) => part && part !== '.' && part !== '..' && !internalFileName(part))) {
    throw new AppError('invalidWorkspaceFile')
  }
  return input
}

function internalFileName(name: string) {
  return name.toLowerCase() === '.git' || name.toLowerCase() === legacyRecoveryDirectory
}

async function workspaceFile(root: string, path: string, mode: 'directory' | 'read') {
  if (await realpath(root) !== root) throw new AppError('workspaceUnavailable', 404)
  const target = join(root, path)
  const canonical = await realpath(target)
  const withinRoot = relative(root, canonical)
  filePath(withinRoot, mode !== 'read')
  if (isAbsolute(withinRoot)) throw new AppError('invalidWorkspaceFile')
  if (mode === 'directory' && canonical !== target) throw new AppError('invalidWorkspaceFile')
  return canonical
}

function descriptorPath(fd: number) {
  return '/proc/self/fd/' + fd
}

async function openWithoutLinks(path: string, flags: number) {
  if (process.platform === 'darwin') return open(path, flags | darwinNoFollowAny)

  const segments = path.split('/').filter(Boolean)
  const name = segments.pop()
  if (name === undefined) return open('/', flags)
  const parentFlags = directoryFlags | linuxPathOnly
  let directory = await open('/', parentFlags)
  try {
    for (const segment of segments) {
      const next = await open(join(descriptorPath(directory.fd), segment), parentFlags)
      const previous = directory
      directory = next
      await previous.close()
    }
    return await open(join(descriptorPath(directory.fd), name), flags)
  } finally {
    await directory.close()
  }
}

async function verifyDirectory(path: string, handle: FileHandle) {
  const expected = await handle.stat({ bigint: true })
  const actual = await lstat(path, { bigint: true })
  if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new AppError('invalidWorkspaceFile')
}

function filesystemError(error: unknown): never {
  if (error instanceof AppError) throw error
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (code === 'ENOENT' || code === 'ENOTDIR') throw new AppError('workspaceFileMissing', 404)
  if (code === 'ELOOP' || code === 'EISDIR') throw new AppError('invalidWorkspaceFile')
  throw new AppError('workspaceFileUnavailable', 502)
}

async function gitVisibility(root: string, path: string, signal: AbortSignal) {
  const git = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', join(root, path)]
  const options = { reject: false, cancelSignal: signal, maxBuffer: 16 * 1024 * 1024 }
  const worktree = await execa('git', [...git, 'rev-parse', '--is-inside-work-tree'], options)
  signal.throwIfAborted()
  if (worktree.exitCode !== 0 || worktree.stdout !== 'true') return undefined

  let trackedChildren: Set<string> | undefined
  let available = true
  return async (nodes: WorkspaceFile[]) => {
    if (!available) return nodes
    const ignored = await execa('git', [...git, 'check-ignore', '-z', '--stdin'], {
      ...options,
      // A ./ prefix makes names beginning with a colon ordinary paths.
      input: nodes.map((node) => './' + node.name).join('\0') + '\0',
    })
    signal.throwIfAborted()
    if (ignored.exitCode === 1) return nodes
    if (ignored.exitCode !== 0) {
      available = false
      return nodes
    }

    const ignoredPaths = new Set(ignored.stdout.split('\0').filter(Boolean).map((entry) => entry.slice(2)))
    if (!trackedChildren && nodes.some((node) => node.kind === 'directory' && ignoredPaths.has(node.name))) {
      const tracked = await execa('git', [
        ...git, '--literal-pathspecs', 'ls-files', '--cached', '--ignored', '--exclude-standard', '-z', '--', '.',
      ], options)
      signal.throwIfAborted()
      if (tracked.exitCode !== 0) {
        available = false
        return nodes
      }
      trackedChildren = new Set(tracked.stdout.split('\0').map((entry) => entry.split('/')[0]))
    }
    return nodes.filter((node) => !ignoredPaths.has(node.name) ||
      (node.kind === 'directory' && trackedChildren?.has(node.name)))
  }
}

async function listFiles(root: string, path: string, signal: AbortSignal) {
  const directory = await workspaceFile(root, path, 'directory')
  const handle = await openWithoutLinks(directory, directoryFlags)
  try {
    const anchored = process.platform === 'linux'
    const result = await listDirectory(anchored ? descriptorPath(handle.fd) : directory, root, path, signal)
    // macOS opendir opens by path. This catches a directory that stayed replaced during the read.
    if (!anchored) await verifyDirectory(directory, handle)
    return result
  } finally {
    await handle.close()
  }
}

async function listDirectory(directory: string, root: string, path: string, signal: AbortSignal) {
  const entries = await opendir(directory, { bufferSize: 256 })
  const nodes: WorkspaceFile[] = []
  const batch: WorkspaceFile[] = []
  let visibility: ReturnType<typeof gitVisibility> | undefined
  async function appendBatch() {
    const filter = await (visibility ??= gitVisibility(root, path, signal))
    nodes.push(...(filter ? await filter(batch) : batch))
    batch.length = 0
  }
  for await (const entry of entries) {
    signal.throwIfAborted()
    const { name } = entry
    const kind = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'link' : null
    // Undecodable bytes can map to a different entry after decoding.
    if (!kind || name.includes('\uFFFD') || internalFileName(name)) continue
    batch.push({ path: path ? path + '/' + name : name, name, kind })
    if (batch.length === 2048) await appendBatch()
    if (nodes.length > maxDirectoryEntries) break
  }
  if (batch.length) await appendBatch()
  const truncated = nodes.length > maxDirectoryEntries
  const visible = nodes.slice(0, maxDirectoryEntries)
  visible.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || fileOrder.compare(a.name, b.name))
  return { nodes: visible, truncated }
}

async function openFile(root: string, path: string) {
  const resolvedPath = await workspaceFile(root, path, 'read')
  const handle = await openWithoutLinks(resolvedPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await handle.stat()).isFile()) throw new AppError('invalidWorkspaceFile')
    return { handle, resolvedPath }
  } catch (error) {
    await handle.close()
    throw error
  }
}

function decodePreviewText(bytes: Buffer, truncated: boolean) {
  if (bytes.includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated })
  } catch {
    return undefined
  }
}

function streamFile(handle: FileHandle, headers: HeadersInit, maxBytes?: number) {
  const options = maxBytes === undefined ? undefined : { start: 0, end: maxBytes - 1 }
  const stream = Readable.toWeb(handle.createReadStream(options)) as unknown as ReadableStream<Uint8Array>
  return new Response(stream, { headers })
}

async function previewFile(root: string, path: string, c: Context) {
  const { handle, resolvedPath } = await openFile(root, path)
  let streaming = false
  try {
    const buffer = Buffer.alloc(maxTextPreviewBytes + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    const truncated = length > maxTextPreviewBytes
    const bytes = buffer.subarray(0, Math.min(length, maxTextPreviewBytes))
    const text = decodePreviewText(bytes, truncated)
    if (text !== undefined) return c.json<WorkspaceFileTextPreview>({ text, truncated })

    const type = getMimeType(resolvedPath)
    if (!type || !previewImageSignatures.get(type)?.test(bytes.toString('latin1', 0, imageSignatureBytes))) {
      throw new AppError('workspaceFileNotText')
    }
    const { size } = await handle.stat()
    if (size > maxImagePreviewBytes) throw new AppError('workspaceFileImageTooLarge', 413)
    const response = streamFile(handle, { 'Content-Type': type }, maxImagePreviewBytes)
    streaming = true
    return response
  } finally {
    if (!streaming) await handle.close()
  }
}

async function deleteFile(root: string, path: string) {
  const directory = dirname(path)
  const parent = await workspaceFile(root, directory === '.' ? '' : directory, 'directory')
  const anchored = process.platform === 'linux'
  const handle = await openWithoutLinks(parent, directoryFlags | (anchored ? linuxPathOnly : 0))
  try {
    const target = join(anchored ? descriptorPath(handle.fd) : parent, basename(path))
    const info = await lstat(target)
    if (!info.isFile() && !info.isSymbolicLink()) throw new AppError('invalidWorkspaceFile')
    // macOS unlink takes a path in Bun. The parent could still change after this check.
    if (!anchored) await verifyDirectory(parent, handle)
    await unlink(target)
  } finally {
    await handle.close()
  }
}

function downloadHeaders(path: string) {
  const name = basename(path)
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16))
  return {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
  }
}

export function workspaceFileRoutes(getWorkspace: (id: string) => Workspace | undefined) {
  const routes = new Hono()
  function root(c: Context) {
    const id = c.req.param('workspaceId')
    const workspace = id && getWorkspace(id)
    if (!workspace) throw new AppError('workspaceNotFound', 404)
    if (workspace.path.split('/').some((name) => name.toLowerCase() === legacyRecoveryDirectory)) {
      throw new AppError('invalidWorkspaceFile')
    }
    return workspace.path
  }
  async function requestPath(c: Context, allowRoot = false) {
    const body = await c.req.json().catch(() => null)
    return filePath(body?.path, allowRoot)
  }

  routes.post('/:workspaceId/files/list', async (c) => {
    const path = await requestPath(c, true)
    return c.json(await listFiles(root(c), path, c.req.raw.signal).catch(filesystemError))
  })
  routes.post('/:workspaceId/files/preview', async (c) => {
    const path = await requestPath(c)
    return previewFile(root(c), path, c).catch(filesystemError)
  })
  routes.post('/:workspaceId/files/delete', async (c) => {
    const path = await requestPath(c)
    await deleteFile(root(c), path).catch(filesystemError)
    return c.json({ ok: true })
  })
  routes.get('/:workspaceId/files/download', async (c) => {
    const path = filePath(c.req.query('path'))
    const headers = downloadHeaders(path)
    const { handle } = await openFile(root(c), path).catch(filesystemError)
    return streamFile(handle, headers)
  })
  return routes
}
