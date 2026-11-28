export const maxAttachmentCount = 5
export const maxAttachmentBytes = 5 * 1024 * 1024
export const maxAttachmentBatchBytes = 12 * 1024 * 1024

export function attachmentLimitError(files: readonly File[]) {
  if (files.length > maxAttachmentCount) return 'tooManyAttachments'
  if (files.some((file) => file.size > maxAttachmentBytes)) return 'attachmentTooLarge'
  if (files.reduce((total, file) => total + file.size, 0) > maxAttachmentBatchBytes) return 'attachmentsTooLarge'
}

export function attachmentName(name: string) {
  return Array.from(name.replace(/\p{Cc}/gu, '').trim()).slice(0, 160).join('') || 'attachment'
}
