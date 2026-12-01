import type { BackendId } from '#/shared/backends.ts'

export const backendsPath = '/backends'
export const backendApiPath = (backend: BackendId) => backendsPath + '/' + backend
export const sessionPath = '/session'
export const threadEventsPath = '/thread-events'
export const messageAttachmentPath = '/messages/with-attachments'
export const messageResultHeader = 'X-Inbox-Message-Result'
