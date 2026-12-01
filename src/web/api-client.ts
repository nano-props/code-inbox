import { messageAttachmentPath, messageResultHeader, sessionPath, threadEventsPath } from '#/shared/api-routes.ts'
import { AppError, isAppErrorCode } from '#/shared/errors.ts'
import type { SessionStatus } from '#/shared/sessions.ts'
import { t } from '#/web/i18n/index.ts'
import { workspaceFilesPath } from '#/shared/workspace-files.ts'
import type { WorkspaceFileList, WorkspaceFileTextPreview } from '#/shared/workspace-files.ts'
import type { BuildInfo } from '#/shared/build-info.ts'
import type { LiveThread, ModelCatalog, Page, SendOptions, Thread, ThreadAction, ThreadHistory, ThreadMutation } from '#/shared/threads.ts'
import type { Workspace, WorkspaceCatalog, WorkspaceOrderEdge } from '#/shared/workspaces.ts'

export const unauthorizedEvent = 'code-inbox:unauthorized'

async function request<T>(
  path: string,
  body?: object,
  { signal, trackMessage, notifyUnauthorized = true, parse = (response) => response.json() }: {
    signal?: AbortSignal
    trackMessage?: boolean
    notifyUnauthorized?: boolean
    parse?: (response: Response) => Promise<T>
  } = {},
): Promise<T> {
  const multipart = body instanceof FormData
  const response = await fetch(
    '/api' + path,
    body === undefined
      ? { signal }
      : {
          method: 'POST',
          signal,
          headers: multipart ? { 'X-Inbox-Upload': '1' } : { 'Content-Type': 'application/json' },
          body: multipart ? body : JSON.stringify(body),
        },
  ).catch(() => {
    throw new AppError(trackMessage ? 'messageDeliveryUnknown' : 'networkError')
  })
  if (!response.ok) {
    if (!signal?.aborted && notifyUnauthorized && response.status === 401 && path !== sessionPath && !path.startsWith(sessionPath + '/')) {
      window.dispatchEvent(new Event(unauthorizedEvent))
    }
    const payload = await response.json().catch(() => null)
    if (trackMessage && (response.status >= 500 || response.status === 408) &&
      (response.headers.get(messageResultHeader) !== 'known' || typeof payload?.error !== 'string')) {
      throw new AppError('messageDeliveryUnknown')
    }
    if (isAppErrorCode(payload?.code)) throw new AppError(payload.code)
    throw new Error(
      typeof payload?.error === 'string' ? payload.error : t('requestFailed', { status: response.status }),
    )
  }
  return parse(response).catch((cause) => {
    if (trackMessage) throw new AppError('messageDeliveryUnknown')
    throw cause
  })
}

async function read<T>(path: string, signal?: AbortSignal, timeout = 8_000): Promise<T> {
  const deadline = AbortSignal.timeout(timeout)
  const readSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    return await request<T>(path, undefined, { signal: readSignal })
  } catch (cause) {
    if (readSignal.aborted && readSignal.reason === deadline.reason) throw new AppError('requestTimedOut')
    throw cause
  }
}

function fileReadSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(15_000)])
}

const threadPath = (id: string) => '/threads/' + encodeURIComponent(id)
function inWorkspace(path: string, workspace: string, cursor?: string, archived = false) {
  const params = new URLSearchParams({ workspace })
  if (cursor) params.set('cursor', cursor)
  if (archived) params.set('archived', '1')
  return path + '?' + params
}

function messageRequest(path: string, workspace: string, body?: object) {
  return request<{ thread: Thread; turnId?: string; live: LiveThread }>(inWorkspace(path, workspace), body, { trackMessage: true })
}

export const api = {
  getSession: (signal: AbortSignal) => read<SessionStatus>(sessionPath, signal, 3_000),
  signIn: (password: string) => request<SessionStatus>(sessionPath + '/login', { password }),
  signOut: () => request<SessionStatus>(sessionPath + '/logout', {}),
  version: (signal: AbortSignal) => request<BuildInfo>('/version', undefined, { signal, notifyUnauthorized: false }),
  workspaces: (signal?: AbortSignal) => read<WorkspaceCatalog>('/workspaces', signal, 3_000),
  addWorkspace: (path: string) => request<Workspace & WorkspaceCatalog>('/workspaces', { path }),
  closeWorkspace: (id: string) => request<WorkspaceCatalog>('/workspaces/' + encodeURIComponent(id) + '/close', {}),
  moveWorkspace: (id: string, edge: WorkspaceOrderEdge) =>
    request<WorkspaceCatalog>('/workspaces/' + encodeURIComponent(id) + '/move', { edge }),
  workspaceFiles: (id: string, path: string, signal: AbortSignal) =>
    request<WorkspaceFileList>(workspaceFilesPath(id) + '/list', { path }, { signal: fileReadSignal(signal) }),
  previewWorkspaceFile: async (id: string, path: string, signal: AbortSignal) => {
    const readSignal = fileReadSignal(signal)
    try {
      return await request<WorkspaceFileTextPreview | Blob>(workspaceFilesPath(id) + '/preview', { path }, {
        signal: readSignal,
        parse: (response) => response.headers.get('Content-Type')?.startsWith('image/') ? response.blob() : response.json(),
      })
    } catch (cause) {
      if (readSignal.reason?.name === 'TimeoutError') throw new AppError('workspaceFilePreviewTimedOut')
      throw cause
    }
  },
  deleteWorkspaceFile: (id: string, path: string) =>
    request<{ ok: true }>(workspaceFilesPath(id) + '/delete', { path }, { signal: AbortSignal.timeout(20_000) }),
  workspaceFileDownload: (id: string, path: string) =>
    '/api' + workspaceFilesPath(id) + '/download?' + new URLSearchParams({ path }),
  models: (workspace: string, provider?: string, signal?: AbortSignal) => {
    const params = new URLSearchParams({ workspace })
    if (provider) params.set('provider', provider)
    return read<ModelCatalog>('/models?' + params, signal)
  },
  subscribeToThreadEvents: (workspace: string) => new EventSource('/api' + inWorkspace(threadEventsPath, workspace)),
  listThreads: (workspace: string, cursor?: string, archived = false, signal?: AbortSignal) =>
    read<Page<Thread>>(inWorkspace('/threads', workspace, cursor, archived), signal),
  getThreadHistory: (workspace: string, id: string, cursor?: string, signal?: AbortSignal) =>
    read<ThreadHistory>(inWorkspace(threadPath(id), workspace, cursor), signal),
  sendMessage: (workspace: string, text: string, threadId: string | undefined, files: readonly File[], options: SendOptions = {}, receipt?: string) => {
    if (!files.length) {
      return messageRequest('/messages', workspace, { text, threadId, ...options, receipt })
    }
    const { model, effort, approvalPolicy, sandbox } = options
    const body = new FormData()
    body.set('text', text)
    if (threadId) body.set('threadId', threadId)
    if (model) body.set('model', model)
    if (effort) body.set('effort', effort)
    if (approvalPolicy) body.set('approvalPolicy', approvalPolicy)
    if (sandbox) body.set('sandbox', sandbox)
    if (receipt) body.set('receipt', receipt)
    for (const file of files) body.append('files', file)
    return messageRequest(messageAttachmentPath, workspace, body)
  },
  messageReceipt: (workspace: string, id: string) => messageRequest('/messages/receipts/' + encodeURIComponent(id), workspace),
  interruptThread: (workspace: string, id: string) => request(inWorkspace(threadPath(id) + '/interrupt', workspace), {}),
  renameThread: (workspace: string, id: string, name: string) =>
    request<Extract<ThreadMutation, { type: 'threadRenamed' }>>(inWorkspace(threadPath(id) + '/name', workspace), { name }),
  changeThread: (workspace: string, id: string, action: ThreadAction) =>
    request<Extract<ThreadMutation, { type: 'threadPlacementChanged' }>>(inWorkspace(threadPath(id) + '/' + action, workspace), {}),
  decideApproval: (workspace: string, threadId: string, id: string, accept: boolean) =>
    request(inWorkspace(threadPath(threadId) + '/approval', workspace), { id, accept }),
}
