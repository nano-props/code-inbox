import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { attachmentName, maxAttachmentCount } from '../shared/attachments.ts'

const attachmentMarker = '\n\nFiles attached by the user (Codex Inbox v1):\n'
const attachmentPlaceholder = 'codex-inbox:attachments:v1'

export interface TextElement {
  byteRange: { start: number; end: number }
  placeholder?: string | null
}

type MessageInput = { type: 'text'; text: string; text_elements: TextElement[] } | { type: 'localImage'; path: string }

interface PreparedMessage {
  input: MessageInput[]
  discard?: () => Promise<void>
}

function imageExtension(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png'
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return '.jpg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return '.webp'
}

export async function prepareMessage(uploadDir: string, text: string, files: readonly File[]): Promise<PreparedMessage> {
  if (!files.length) return { input: [{ type: 'text', text, text_elements: [] }] }

  await mkdir(uploadDir, { recursive: true, mode: 0o700 })
  const batchDir = await mkdtemp(join(uploadDir, 'batch-'))
  const discard = () => rm(batchDir, { recursive: true, force: true })
  try {
    const attachments: { name: string; path: string }[] = []
    const images: MessageInput[] = []
    for (const [index, file] of files.entries()) {
      const name = attachmentName(file.name)
      const bytes = Buffer.from(await file.arrayBuffer())
      const image = imageExtension(bytes)
      const extension = extname(name)
      const path = join(batchDir, `${index + 1}${image ?? (/^\.[a-z\d]{1,12}$/i.test(extension) ? extension : '')}`)
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
      attachments.push({ name, path })
      if (image) images.push({ type: 'localImage', path })
    }
    const message = text + attachmentMarker + JSON.stringify(attachments)
    const textElement = {
      byteRange: { start: Buffer.byteLength(text), end: Buffer.byteLength(message) },
      placeholder: attachmentPlaceholder,
    }
    return { input: [{ type: 'text', text: message, text_elements: [textElement] }, ...images], discard }
  } catch (error) {
    await discard().catch(() => {})
    throw error
  }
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
  return dirname(dirname(path)) === uploadDir && /^batch-[a-z\d]+$/i.test(basename(dirname(path)))
    && /^\d+(?:\.[a-z\d]+)?$/i.test(basename(path))
}

export function readAttachmentText(text: string, elements: TextElement[] | undefined, uploadDir: string) {
  const offset = text.lastIndexOf(attachmentMarker)
  if (offset < 0) return { text }
  const files = parseAttachments(text.slice(offset + attachmentMarker.length))
  if (!files) return { text }
  const marked = elements?.some(({ placeholder, byteRange }) => placeholder === attachmentPlaceholder
    && byteRange.start === Buffer.byteLength(text.slice(0, offset)) && byteRange.end === Buffer.byteLength(text))
  // Early Inbox uploads did not include a protocol span. Their paths still identify the owned batch.
  const fromInbox = marked || files.every(({ path }) => isInboxFile(path, uploadDir))
  return fromInbox ? { text: text.slice(0, offset), attachments: files.map(({ name }) => attachmentName(name)) } : { text }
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
