import { setTimeout as wait } from 'node:timers/promises'
import type { Approval, Message, ModelCatalog, ModelOption, Page, PlanStep, Thread, ThreadAction, Turn } from '#/shared/threads.ts'
import { AppError } from '#/shared/errors.ts'
import { activityFromItems, readActivityItem, readFileChanges } from '#/server/threads/codex-activity.ts'
import type { CodexActivityItem } from '#/server/threads/codex-activity.ts'
import { CodexRequestError } from '#/server/threads/codex-client.ts'
import type { Codex } from '#/server/threads/codex-client.ts'
import { messagePreview, readAttachmentText } from '#/server/threads/message-attachments.ts'
import type { TextElement } from '#/server/threads/message-attachments.ts'
import { threadHistoryPageSize, TurnStartRejected } from '#/server/threads/thread-backend.ts'
import type { StartTurn, ThreadBackend, TurnSnapshot } from '#/server/threads/thread-backend.ts'

type CodexThread = Omit<Thread, 'backend' | 'canOpen'>

interface CodexItem extends CodexActivityItem {
  text?: string
  clientId?: string | null
  content?: { type: string; text?: string; text_elements?: TextElement[] }[]
}

interface CodexTurn {
  id: string
  status: Turn['status']
  startedAt?: number | null
  items: CodexItem[]
  error?: { message: string } | null
}

interface CodexModel {
  model: string
  displayName: string
  hidden?: boolean
  isDefault?: boolean
  supportedReasoningEfforts?: { reasoningEffort: string }[]
  defaultReasoningEffort?: string
}

interface ThreadSettings {
  model?: string
  modelProvider?: string
  reasoningEffort?: string | null
  sandbox?: { type: string }
}

function chatMessage(item: CodexItem): Message | undefined {
  if (item.type === 'agentMessage') {
    return { id: item.id, role: 'assistant', text: item.text ?? '' }
  }
  if (item.type === 'userMessage') {
    const parts = (item.content ?? []).filter((part) => part.type === 'text').map((part) =>
      readAttachmentText(part.text ?? '', part.text_elements),
    )
    const attachments = parts.flatMap((part) => part.attachments ?? [])
    return {
      id: item.id,
      role: 'user',
      text: parts.map((part) => part.text).join('\n'),
      ...(attachments.length ? { attachments } : {}),
    }
  }
}

function threadSummary({ id, name, preview, cwd, updatedAt, model, modelProvider, reasoningEffort }: CodexThread, uploadDir: string): Thread {
  return {
    backend: 'codex', id, name, preview: messagePreview(preview, uploadDir), cwd, updatedAt,
    ...(model && { model }), ...(modelProvider && { modelProvider }),
    ...(reasoningEffort && { reasoningEffort }),
  }
}

function chatTurn(turn: CodexTurn): Turn {
  return {
    id: turn.id,
    status: turn.status,
    startedAt: turn.startedAt == null ? undefined : turn.startedAt * 1000,
    messages: turn.items.flatMap((item) => chatMessage(item) ?? []),
    activity: activityFromItems(turn.items, turn.status === 'inProgress' ? 'inProgress' : 'completed'),
    error: turn.error?.message,
  }
}

function turnSnapshot(response: { turn: CodexTurn }): TurnSnapshot {
  return {
    get id() { return response.turn.id },
    get receiptId() {
      return response.turn.items?.find((item) => item.type === 'userMessage')?.clientId ?? undefined
    },
    read: () => chatTurn(response.turn),
  }
}

const placementChanges = new Map<string, ThreadAction>([
  ['thread/archived', 'archive'],
  ['thread/unarchived', 'unarchive'],
  ['thread/deleted', 'delete'],
])

function isMissingThread(error: unknown) {
  return error instanceof CodexRequestError &&
    (error.message.startsWith('thread not loaded: ') || error.message.startsWith('invalid thread id: '))
}

export function createCodexBackend(codex: Pick<Codex, 'request' | 'listeners' | 'reply' | 'disconnectListeners'>, uploadDir: string): ThreadBackend {
  async function workspaceSandboxPolicy(workspace: string) {
    const { config } = await codex.request<{
      config: {
        sandbox_workspace_write?: {
          writable_roots?: string[]
          network_access?: boolean
          exclude_tmpdir_env_var?: boolean
          exclude_slash_tmp?: boolean
        } | null
      }
    }>('config/read', { cwd: workspace })
    const settings = config.sandbox_workspace_write
    return {
      type: 'workspaceWrite' as const,
      writableRoots: settings?.writable_roots,
      networkAccess: settings?.network_access,
      excludeTmpdirEnvVar: settings?.exclude_tmpdir_env_var,
      excludeSlashTmp: settings?.exclude_slash_tmp,
    }
  }

  function readTurns(threadId: string, cursor: string | undefined, limit: number) {
    return codex.request<Page<CodexTurn>>('thread/turns/list', {
      threadId, cursor, itemsView: 'full', sortDirection: 'desc', limit,
    })
  }

  async function isArchived(workspace: string, threadId: string) {
    const { data } = await codex.request<Page<CodexThread>>('thread/list', {
      cwd: workspace, includedThreadIds: [threadId], modelProviders: [], archived: true, limit: 1,
    })
    return data.some((thread) => thread.id === threadId)
  }

  return {
    listen(isManaged, listener, onDisconnect) {
      codex.disconnectListeners.add(onDisconnect)
      codex.listeners.add(({ method, params, id }) => {
        const event = params as {
          threadId?: string
          turnId?: string
          turn: CodexTurn
          item: CodexItem
          itemId: string
          delta: string
          summaryIndex: number
          plan: PlanStep[]
          explanation?: string | null
          requestId: number | string
          reason?: string | null
          command?: string | null
          cwd?: string | null
          grantRoot?: string | null
        } | undefined
        const threadId = event?.threadId
        if (id !== undefined && method) {
          const reject = () => codex.reply({ id, error: { code: -32601, message: 'This request is unavailable in code-inbox' } })
          if (!event || !threadId || !isManaged(threadId)) return reject()
          const common = {
            id: JSON.stringify(id), reason: event.reason ?? undefined,
            options: [{ id: 'decline', kind: 'reject_once' }, { id: 'accept', kind: 'allow_once' }] as const,
          }
          let approval: Approval
          switch (method) {
            case 'item/commandExecution/requestApproval':
              approval = { ...common, kind: 'runCommand', command: event.command ?? undefined, cwd: event.cwd ?? undefined }
              break
            case 'item/fileChange/requestApproval':
              approval = { ...common, kind: 'changeFiles', grantRoot: event.grantRoot ?? undefined }
              break
            default:
              return reject()
          }
          listener({
            type: 'approvalRequested', threadId, itemId: event.itemId, approval,
            respond: (decision) => codex.reply({ id, result: { decision } }),
          })
          return
        }
        if (!threadId || !event || !isManaged(threadId)) return
        const action = method && placementChanges.get(method)
        if (action) {
          listener({ type: 'placementChanged', threadId, action })
          return
        }
        const { turnId, itemId, delta } = event
        switch (method) {
          case 'turn/started':
          case 'turn/completed':
            listener({ type: method === 'turn/started' ? 'turnStarted' : 'turnCompleted', threadId, turn: turnSnapshot(event) })
            break
          case 'item/started':
          case 'item/completed': {
            const item = event.item
            const completed = method === 'item/completed'
            listener({
              type: completed ? 'itemCompleted' : 'itemStarted', threadId, turnId, itemId: item.id,
              message: completed ? chatMessage(item) : undefined,
              activity: turnId ? readActivityItem(item, completed ? 'completed' : 'inProgress') : undefined,
              changes: !completed && item.type === 'fileChange' && item.changes?.length
                ? readFileChanges(item.changes) : undefined,
            })
            break
          }
          case 'item/reasoning/summaryTextDelta':
            if (turnId) listener({ type: 'summaryDelta', threadId, turnId, itemId, index: event.summaryIndex, delta })
            break
          case 'turn/plan/updated':
            if (turnId) listener({
              type: 'planUpdated', threadId, turnId,
              readPlan() {
                return {
                  explanation: event.explanation?.slice(0, 2000),
                  steps: event.plan.slice(0, 20).map(({ step, status }) => ({ step: step.slice(0, 1000), status })),
                }
              },
            })
            break
          case 'item/agentMessage/delta':
            if (turnId) listener({ type: 'messageDelta', threadId, turnId, message: { id: itemId, role: 'assistant', text: delta } })
            break
          case 'serverRequest/resolved':
            listener({ type: 'approvalResolved', threadId, approvalId: JSON.stringify(event.requestId) })
            break
        }
      })
    },
    async models(workspace: string, provider?: string): Promise<ModelCatalog> {
      const config = provider ? undefined : (await codex.request<{
        config: { model?: string | null; model_provider?: string | null; model_reasoning_effort?: string | null }
      }>('config/read', { cwd: workspace })).config
      const models = new Map<string, ModelOption>()
      let defaultModel = config?.model ?? null
      let cursor: string | null = null
      do {
        const page: Page<CodexModel> = await codex.request('model/list', {
          modelProvider: provider ?? config?.model_provider ?? undefined, includeHidden: false, cursor,
        })
        for (const { model, displayName, hidden, isDefault, supportedReasoningEfforts, defaultReasoningEffort } of page.data) {
          if (isDefault) defaultModel ??= model
          if (!hidden) models.set(model, {
            model, displayName, defaultReasoningEffort,
            reasoningEfforts: [...new Set(supportedReasoningEfforts?.map(({ reasoningEffort }) => reasoningEffort))],
          })
        }
        cursor = page.nextCursor
      } while (cursor)
      return {
        models: [...models.values()], defaultModel,
        defaultReasoningEffort: config?.model_reasoning_effort ?? (defaultModel ? models.get(defaultModel)?.defaultReasoningEffort : undefined) ?? null,
      }
    },
    async listThreads(workspace, cursor, archived) {
      const page = await codex.request<Page<CodexThread>>('thread/list', {
        cwd: workspace, sourceKinds: ['cli', 'vscode', 'appServer'], modelProviders: [],
        sortKey: 'updated_at', limit: 40, cursor, archived,
      })
      return { data: page.data.map((thread) => threadSummary(thread, uploadDir)), nextCursor: page.nextCursor }
    },
    async readThread(workspace, threadId) {
      const { thread } = await codex.request<{ thread: CodexThread }>('thread/read', { threadId }).catch((error: unknown) => {
        if (isMissingThread(error)) {
          throw new AppError('threadNotFound', 404)
        }
        throw error
      })
      if (thread.cwd !== workspace) throw new AppError('wrongWorkspace', 502)
      return threadSummary(thread, uploadDir)
    },
    async findTurnByReceipt(threadId, receiptId, { latestOnly }) {
      let cursor: string | undefined
      const cursors = new Set<string>()
      do {
        const page: Page<CodexTurn> | undefined = await readTurns(threadId, cursor, 25).catch((error: unknown) => {
          if (isMissingThread(error)) return undefined
          throw error
        })
        if (!page) return null
        for (const turn of page.data) {
          for (const item of turn.items) {
            if (item.type !== 'userMessage') continue
            if (item.clientId === receiptId) return chatTurn(turn)
          }
        }
        cursor = latestOnly ? undefined : page.nextCursor ?? undefined
        if (cursor && cursors.has(cursor)) throw new Error('Codex returned a repeated turn cursor')
        if (cursor) cursors.add(cursor)
      } while (cursor)
      return null
    },
    async readHistory(workspace, threadId, cursor) {
      const [page, archived] = await Promise.all([
        readTurns(threadId, cursor, threadHistoryPageSize).catch((error: unknown) => {
          if (isMissingThread(error)) throw new AppError('threadNotFound', 404)
          throw error
        }),
        isArchived(workspace, threadId),
      ])
      return { data: page.data.map(chatTurn), nextCursor: page.nextCursor, archived }
    },
    async openThread(workspace, { model, effort, approvalPolicy = 'on-request', sandbox }, existing) {
      const fullAccess = sandbox === 'danger-full-access'
      const permissions = {
        sandbox: fullAccess ? 'danger-full-access' : 'workspace-write',
        approvalPolicy: fullAccess ? 'never' : approvalPolicy,
      }
      let thread: Thread
      let threadSandbox: ThreadSettings['sandbox']
      if (existing) {
        const resumed = await codex.request<ThreadSettings>(
          'thread/resume', { ...permissions, cwd: workspace, threadId: existing.id, excludeTurns: true },
        )
        existing.model ??= resumed.model
        existing.modelProvider ??= resumed.modelProvider
        existing.reasoningEffort ??= resumed.reasoningEffort ?? undefined
        thread = existing
        threadSandbox = resumed.sandbox
      } else {
        const started = await codex.request<ThreadSettings & { thread: CodexThread }>(
          'thread/start', { ...permissions, cwd: workspace, model },
        )
        thread = threadSummary({
          ...started.thread,
          model: started.model ?? started.thread.model,
          modelProvider: started.modelProvider ?? started.thread.modelProvider,
          reasoningEffort: started.reasoningEffort ?? started.thread.reasoningEffort,
        }, uploadDir)
        threadSandbox = started.sandbox
      }

      const inheritedEffort = existing && (!model || model === thread.model) ? thread.reasoningEffort : undefined
      function startTurnWithPolicy(
        sandboxPolicy?: { type: 'dangerFullAccess' } | Awaited<ReturnType<typeof workspaceSandboxPolicy>>,
      ): StartTurn {
        return (message, onLateResponse, receiptId) => codex.request<{ turn: CodexTurn }>('turn/start', {
          threadId: thread.id,
          ...(receiptId && { clientUserMessageId: receiptId }),
          input: [
            { type: 'text', text: message.text, text_elements: message.textElements },
            ...message.imagePaths.map((path) => ({ type: 'localImage', path })),
          ],
          model: existing ? model ?? thread.model : undefined,
          effort: effort ?? inheritedEffort,
          approvalPolicy: permissions.approvalPolicy,
          sandboxPolicy,
        }, (response) => {
          if ('error' in response) onLateResponse(response)
          else onLateResponse({ turn: turnSnapshot(response.result) })
        }).then(
          turnSnapshot,
          (error: unknown) => {
            if (error instanceof CodexRequestError) throw new TurnStartRejected(error)
            throw error
          },
        )
      }
      return {
        thread,
        prepareTurn() {
          if (fullAccess) return startTurnWithPolicy({ type: 'dangerFullAccess' })
          // A resumed live thread can retain the previous turn's sandbox.
          if (threadSandbox?.type === 'dangerFullAccess') return workspaceSandboxPolicy(workspace).then(startTurnWithPolicy)
          return startTurnWithPolicy()
        },
      }
    },
    async interruptTurn(threadId, turnId, isCurrent) {
      // App Server can acknowledge turn/start before it accepts an interrupt for that turn.
      for (const retryDelay of [50, 100, 200, 400, null]) {
        if (!isCurrent()) return
        try {
          await codex.request('turn/interrupt', { threadId, turnId })
          return
        } catch (error) {
          if (!(error instanceof CodexRequestError)
            || (error.message !== 'no active turn to interrupt' && error.message !== `turn ${turnId} is not active`)) throw error
          if (!isCurrent()) return
          if (retryDelay === null) throw error
          await wait(retryDelay)
        }
      }
    },
    renameThread(threadId, name) {
      return codex.request('thread/name/set', { threadId, name })
    },
    changeThread(threadId, action) {
      return codex.request(`thread/${action}`, { threadId })
    },
  }
}
