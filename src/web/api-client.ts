import { backendApiPath, backendsPath, messageAttachmentPath, messageResultHeader, sessionPath, threadEventsPath } from '#/shared/api-routes.ts'
import { AppError, isAppErrorCode } from '#/shared/errors.ts'
import type { SessionStatus } from '#/shared/sessions.ts'
import { t } from '#/web/i18n/index.ts'
import { workspaceFilesPath } from '#/shared/workspace-files.ts'
import type { WorkspaceFileList, WorkspaceFileTextPreview } from '#/shared/workspace-files.ts'
import type { BuildInfo } from '#/shared/build-info.ts'
import type { BackendAvailability, ThreadScope } from '#/shared/backends.ts'
import type { MessageReceipt, MessageResult, ModelCatalog, ThreadListPage, SendOptions, ThreadAction, ThreadHistory, ThreadMutation } from '#/shared/threads.ts'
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
function inBackend(path: string, { workspaceId, backend }: ThreadScope, cursor?: string, archived = false) {
  const params = new URLSearchParams({ workspace: workspaceId })
  if (cursor) params.set('cursor', cursor)
  if (archived) params.set('archived', '1')
  return backendApiPath(backend) + path + '?' + params
}

function messageRequest<T = MessageResult>(path: string, scope: ThreadScope, timeout: number, body?: object) {
  return request<T>(inBackend(path, scope), body, {
    trackMessage: true,
    signal: AbortSignal.timeout(timeout),
  })
}

export const api = {
  getSession: (signal: AbortSignal) => read<SessionStatus>(sessionPath, signal, 3_000),
  signIn: (password: string) => request<SessionStatus>(sessionPath + '/login', { password }),
  signOut: () => request<SessionStatus>(sessionPath + '/logout', {}),
  version: (signal: AbortSignal) => request<BuildInfo>('/version', undefined, { signal, notifyUnauthorized: false }),
  backendAvailability: (signal?: AbortSignal) => read<BackendAvailability>(backendsPath, signal, 3_000),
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
  models: (scope: ThreadScope, provider: string | undefined, signal: AbortSignal, threadId?: string) => {
    const params = new URLSearchParams()
    if (provider) params.set('provider', provider)
    if (threadId) params.set('threadId', threadId)
    return read<ModelCatalog>(inBackend('/models', scope) + '&' + params, signal)
  },
  subscribeToThreadEvents: (scope: ThreadScope) => new EventSource('/api' + inBackend(threadEventsPath, scope)),
  listThreads: (scope: ThreadScope, cursor: string | undefined, archived: boolean, signal: AbortSignal) =>
    read<ThreadListPage>(inBackend('/threads', scope, cursor, archived), signal),
  getThreadHistory: (scope: ThreadScope, id: string, cursor?: string, signal?: AbortSignal) =>
    read<ThreadHistory>(inBackend(threadPath(id), scope, cursor), signal),
  sendMessage: (scope: ThreadScope, text: string, threadId: string | undefined, files: readonly File[], options: SendOptions, receipt?: string) => {
    if (!files.length) {
      return messageRequest('/messages', scope, 90_000, { text, threadId, ...options, receipt })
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
    return messageRequest(messageAttachmentPath, scope, 180_000, body)
  },
  messageReceipt: (scope: ThreadScope, id: string) => messageRequest<MessageReceipt>('/messages/receipts/' + encodeURIComponent(id), scope, 8_000),
  async interruptThread(scope: ThreadScope, id: string, turnId: string) {
    const signal = AbortSignal.timeout(40_000)
    try {
      await request(inBackend(threadPath(id) + '/interrupt', scope), { turnId }, { signal })
    } catch (cause) {
      if (signal.aborted) throw new AppError('stopUnconfirmed')
      throw cause
    }
  },
  renameThread: (scope: ThreadScope, id: string, name: string) =>
    request<Extract<ThreadMutation, { type: 'threadRenamed' }>>(inBackend(threadPath(id) + '/name', scope), { name }),
  changeThread: (scope: ThreadScope, id: string, action: ThreadAction) =>
    request<Extract<ThreadMutation, { type: 'threadPlacementChanged' }>>(inBackend(threadPath(id) + '/' + action, scope), {}),
  decideApproval: (scope: ThreadScope, threadId: string, id: string, optionId: string) =>
    request(inBackend(threadPath(threadId) + '/approval', scope), { id, optionId }, { signal: AbortSignal.timeout(5_000) }),
}
