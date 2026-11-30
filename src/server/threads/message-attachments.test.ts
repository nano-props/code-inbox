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
  const input = prepared.input[0]
  if (input.type !== 'text') throw new Error('Expected a text input')
  expect(input.text_elements[0].placeholder).toBe('code-inbox:attachments:v1')
  expect(readAttachmentText(input.text, input.text_elements)).toEqual({
    text: '附件 example', attachments: ['说明.txt'],
  })
  expect(readAttachmentText(input.text, undefined)).toEqual({ text: input.text })
  expect(messagePreview(input.text, directory)).toBe('附件 example')
  expect(messagePreview(input.text.slice(0, -2), directory)).toBe('附件 example')
  expect(messagePreview(input.text.slice('附件 example'.length).trimStart(), directory)).toBe('说明.txt')

  const reopened = await openAttachmentStore(directory, capacity)
  await expect(reopened.prepare('', files)).rejects.toMatchObject({ code: 'attachmentStorageFull' })
  expect((await reopened.prepare('text only', [])).input).toEqual([
    { type: 'text', text: 'text only', text_elements: [] },
  ])

  await Promise.all([prepared.discard?.(), prepared.discard?.()])
  await store.prepare('', files)
  await expect(store.prepare('', files)).rejects.toMatchObject({ code: 'attachmentStorageFull' })
})
