import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { attachmentName, maxAttachmentCount } from '#/shared/attachments.ts'
import { AppError } from '#/shared/errors.ts'

const attachmentMarker = '\n\nFiles attached by the user (Code Inbox v1):\n'
const attachmentPlaceholder = 'code-inbox:attachments:v1'
const batchName = /^batch-[a-z\d]+$/i
const batchOverhead = 4096
const fileCost = (size: number) => Math.max(4096, size)

export interface TextElement {
  byteRange: { start: number; end: number }
  placeholder?: string | null
}

export interface MessageContent {
  text: string
  textElements: TextElement[]
  imagePaths: string[]
}

interface PreparedMessage extends MessageContent {
  discard?: () => Promise<void>
}

function imageExtension(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png'
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return '.jpg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return '.webp'
}

export async function openAttachmentStore(uploadDir: string, capacity: number) {
  const directories = await readdir(uploadDir, { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  })
  let used = 0
  for (const directory of directories) {
    if (!directory.isDirectory() || !batchName.test(directory.name)) continue
    used += batchOverhead
    const path = join(uploadDir, directory.name)
    for (const file of await readdir(path, { withFileTypes: true })) {
      if (file.isFile()) used += fileCost((await stat(join(path, file.name))).size)
    }
  }

  async function removeBatch(path: string, cost: number) {
    await rm(path, { recursive: true, force: true })
    used -= cost
  }

  async function prepare(text: string, files: readonly File[]): Promise<PreparedMessage> {
    if (!files.length) return { text, textElements: [], imagePaths: [] }

    const cost = batchOverhead + files.reduce((total, file) => total + fileCost(file.size), 0)
    if (cost > capacity - used) throw new AppError('attachmentStorageFull', 507)
    // Reserve space before yielding so concurrent uploads share the same quota.
    used += cost
    let batchDir: string | undefined
    try {
      await mkdir(uploadDir, { recursive: true, mode: 0o700 })
      const directory = await mkdtemp(join(uploadDir, 'batch-'))
      batchDir = directory
      const message = await writeBatch(directory, text, files)
      let removal: Promise<void> | undefined
      return { ...message, discard: () => removal ??= removeBatch(directory, cost) }
    } catch (error) {
      if (batchDir) await removeBatch(batchDir, cost).catch(() => {})
      else used -= cost
      if (error instanceof Error && 'code' in error && (error.code === 'ENOSPC' || error.code === 'EDQUOT')) {
        throw new AppError('attachmentStorageFull', 507)
      }
      throw error
    }
  }
  return { directory: uploadDir, prepare }
}

export type AttachmentStore = Awaited<ReturnType<typeof openAttachmentStore>>

async function writeBatch(directory: string, text: string, files: readonly File[]): Promise<MessageContent> {
  const attachments: { name: string; path: string }[] = []
  const imagePaths: string[] = []
  for (const [index, file] of files.entries()) {
    const name = attachmentName(file.name)
    const bytes = Buffer.from(await file.arrayBuffer())
    const image = imageExtension(bytes)
    const extension = extname(name)
    const path = join(directory, `${index + 1}${image ?? (/^\.[a-z\d]{1,12}$/i.test(extension) ? extension : '')}`)
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
    attachments.push({ name, path })
    if (image) imagePaths.push(path)
  }
  const message = text + attachmentMarker + JSON.stringify(attachments)
  const textElement = {
    byteRange: { start: Buffer.byteLength(text), end: Buffer.byteLength(message) },
    placeholder: attachmentPlaceholder,
  }
  return { text: message, textElements: [textElement], imagePaths }
}

function parseAttachments(json: string): { name: string; path: string }[] | undefined {
  try {
    const files = JSON.parse(json)
    if (Array.isArray(files) && files.length > 0 && files.length <= maxAttachmentCount && files.every((file) =>
      typeof file?.name === 'string' && typeof file?.path === 'string',
    )) return files
  } catch {}
}

function isInboxFile(path: string, uploadDir: string) {
  return dirname(dirname(path)) === uploadDir && batchName.test(basename(dirname(path)))
    && /^\d+(?:\.[a-z\d]+)?$/i.test(basename(path))
}

export function readAttachmentText(text: string, elements: TextElement[] | undefined) {
  const offset = text.lastIndexOf(attachmentMarker)
  if (offset < 0) return { text }
  const body = text.slice(0, offset)
  const marked = elements?.some(({ placeholder, byteRange }) => placeholder === attachmentPlaceholder
    && byteRange.start === Buffer.byteLength(body) && byteRange.end === Buffer.byteLength(text))
  if (!marked) return { text }
  const files = parseAttachments(text.slice(offset + attachmentMarker.length))
  return files ? { text: body, attachments: files.map(({ name }) => attachmentName(name)) } : { text }
}

export function messagePreview(preview: string, uploadDir: string) {
  // Codex can truncate a preview before the attachment metadata ends.
  const marker = preview.startsWith(attachmentMarker.trimStart()) ? attachmentMarker.trimStart() : attachmentMarker
  const offset = preview.lastIndexOf(marker)
  if (offset < 0) return preview
  const tail = preview.slice(offset + marker.length)
  if (!tail.startsWith('[{"name":')) return preview
  const files = parseAttachments(tail)
  if (files) {
    if (!files.every(({ path }) => isInboxFile(path, uploadDir))) return preview
    return preview.slice(0, offset).trimEnd() || files.map(({ name }) => attachmentName(name)).join(', ')
  }
  const pathPrefix = JSON.stringify(join(uploadDir, 'batch-')).slice(0, -1)
  const partialPath = /"path":("(?:[^"\\]|\\.)*)$/.exec(tail)?.[1]
  if (!tail.includes(`"path":${pathPrefix}`) && (!partialPath || !pathPrefix.startsWith(partialPath))) return preview
  return preview.slice(0, offset).trimEnd()
}

export function readAgentAttachmentText(text: string, uploadDir: string) {
  const offset = text.lastIndexOf(attachmentMarker)
  if (offset < 0) return { text }
  const files = parseAttachments(text.slice(offset + attachmentMarker.length))
  if (!files?.every(({ path }) => isInboxFile(path, uploadDir))) return { text }
  return { text: text.slice(0, offset), attachments: files.map(({ name }) => attachmentName(name)) }
}
