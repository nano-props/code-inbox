import type { AcpBackendOptions } from '#/server/threads/acp/acp-backend.ts'

export const devinUserMessageIdFromMeta: AcpBackendOptions['userMessageIdFromMeta'] = {
  update: (meta) => meta?.['cognition.ai/clientMessageId'],
  prompt: (meta) => meta?.['cognition.ai/userMessageId'],
}
