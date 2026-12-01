import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { messagePreview, openAttachmentStore, readAttachmentText } from '#/server/threads/message-attachments.ts'

let temporary: string | undefined

afterEach(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true })
})

test('reservations share the quota and retained files count after restart', async () => {
  temporary = await mkdtemp(join(tmpdir(), 'inbox-quota-'))
  const directory = join(temporary, 'uploads')
  const capacity = 8192
  const files = [new File(['sample'], '说明.txt')]
  const store = await openAttachmentStore(directory, capacity)
  const first = store.prepare('附件 example', files)
  await expect(store.prepare('', files)).rejects.toMatchObject({ code: 'attachmentStorageFull', status: 507 })
  const prepared = await first
  expect(prepared.textElements[0].placeholder).toBe('code-inbox:attachments:v1')
  expect(readAttachmentText(prepared.text, prepared.textElements)).toEqual({
    text: '附件 example', attachments: ['说明.txt'],
  })
  expect(readAttachmentText(prepared.text, undefined)).toEqual({ text: prepared.text })
  expect(messagePreview(prepared.text, directory)).toBe('附件 example')
  expect(messagePreview(prepared.text.slice(0, -2), directory)).toBe('附件 example')
  expect(messagePreview(prepared.text.slice('附件 example'.length).trimStart(), directory)).toBe('说明.txt')

  const reopened = await openAttachmentStore(directory, capacity)
  await expect(reopened.prepare('', files)).rejects.toMatchObject({ code: 'attachmentStorageFull' })
  expect(await reopened.prepare('text only', [])).toEqual({
    text: 'text only', textElements: [], imagePaths: [],
  })

  await Promise.all([prepared.discard?.(), prepared.discard?.()])
  await store.prepare('', files)
  await expect(store.prepare('', files)).rejects.toMatchObject({ code: 'attachmentStorageFull' })
})
