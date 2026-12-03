export const appErrors = {
  incorrectPassword: 'Incorrect password',
  signInRequired: 'Sign in to continue',
  invalidWorkspacePath: 'Enter an absolute directory path on the server',
  workspaceUnavailable: 'The server cannot open that directory',
  workspaceNotFound: 'Workspace not found',
  invalidWorkspaceFile: 'This file path or file type is unavailable in the workspace',
  workspaceFileMissing: 'The file or directory no longer exists',
  workspaceFileUnavailable: 'The server could not access the file or directory',
  workspaceFileNotText: 'This file cannot be previewed as UTF-8 text. You can download it.',
  workspaceFileImageTooLarge: 'This image is too large to preview. Use Download to save the original.',
  workspaceFileImageDecodeFailed: 'Could not display this image. You can download it.',
  workspaceFilePreviewTimedOut: 'The preview took too long to load. Try again or use Download to save the file.',
  invalidWorkspaceOrder: 'Invalid workspace position',
  invalidMessage: 'Enter a message of up to 32,000 characters',
  backendOperationUnsupported: 'This agent does not support this operation',
  invalidModel: 'Invalid model selection',
  invalidReasoningEffort: 'Invalid reasoning effort',
  invalidApprovalPolicy: 'Invalid approval mode',
  approvalModeChanged: 'Another tab selected full access. Select it here to enable it in this tab.',
  approvalModeNotSaved: 'Could not save the permission mode. It applies only to this tab.',
  messageDeliveryUnknown: 'Could not confirm delivery. Check the message status before sending another message.',
  messageReceiptMissing: 'The server has no record of this message. Sending it again may create a duplicate.',
  messageReceiptUnverifiable: 'The server could not verify delivery. Sending the message again may create a duplicate.',
  messageNotAccepted: 'The agent did not receive the message. You can send it again.',
  previousMessageUnconfirmed: 'An earlier message in this thread is still unconfirmed. Check its status before sending another.',
  stopUnconfirmed: 'The reply may still be running. Try stopping it again.',
  invalidAttachments: 'Select valid files to attach',
  tooManyAttachments: 'Attach up to 5 files per message',
  attachmentTooLarge: 'Each attachment must be 5 MiB or smaller',
  attachmentsTooLarge: 'Attachments must total 12 MiB or less',
  attachmentStorageFull: 'Attachment storage is full. Ask the administrator to clear space or raise the limit.',
  invalidHistoryCursor: 'Invalid history page cursor',
  invalidTitle: 'Enter a title of up to 120 characters',
  invalidApproval: 'Invalid approval decision',
  threadNotFound: 'Thread not found',
  wrongWorkspace: 'Thread is outside this workspace',
  replyRunning: 'A reply is already running in this thread',
  threadChanging: 'This thread is already being updated',
  approvalResolved: 'This approval is no longer pending',
  networkError: 'Unable to connect to the server',
  requestTimedOut: 'The server took too long to respond',
}

type AppErrorCode = keyof typeof appErrors

export function isAppErrorCode(value: unknown): value is AppErrorCode {
  return typeof value === 'string' && Object.hasOwn(appErrors, value)
}

export class AppError extends Error {
  constructor(
    readonly code: AppErrorCode,
    readonly status: 400 | 401 | 404 | 413 | 502 | 507 = 400,
  ) {
    super(appErrors[code])
  }
}
