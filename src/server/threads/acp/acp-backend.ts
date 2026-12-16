import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { RequestError } from '@agentclientprotocol/sdk/unstable'
import type {
  ContentBlock, RequestPermissionOutcome, SessionConfigOption, SessionInfo, SessionNotification, SessionUpdate,
} from '@agentclientprotocol/sdk/unstable'
import { backendNames } from '#/shared/backends.ts'
import type { BackendId } from '#/shared/backends.ts'
import { AppError } from '#/shared/errors.ts'
import type { Approval, ModelCatalog, Thread, ThreadHistory, Turn, TurnStopReason } from '#/shared/threads.ts'
import type { BackendThreadEvent, ThreadBackend, TurnSnapshot } from '#/server/threads/thread-backend.ts'
import { threadHistoryPageSize, TurnStartRejected } from '#/server/threads/thread-backend.ts'
import { lazyAgentProcess } from '#/server/threads/agent-process.ts'
import { readAgentAttachmentText } from '#/server/threads/message-attachments.ts'
import type { MessageContent } from '#/server/threads/message-attachments.ts'
import { acpDeadline, startAcpClient } from '#/server/threads/acp/acp-client.ts'
import { createAcpTurn, replayAcpHistory, toolActivity } from '#/server/threads/acp/acp-turn.ts'

type AcpBackendId = Exclude<BackendId, 'codex'>
type Meta = Record<string, unknown> | null | undefined

export interface AcpBackendOptions {
  backend: AcpBackendId
  executable: string
  cwd: string
  uploadDir: string
  listByDirectory?: boolean
  includeSession?: (session: SessionInfo) => boolean
  userMessageIdFromMeta?: { update(meta: Meta): unknown; prompt(meta: Meta): unknown }
}

type Replay = NonNullable<ThreadHistory['replays']>[number]

interface HistoryHandoff {
  turnId: string
  agentMessageId: string
  hasReply: boolean
  replay?: Replay
}

interface Session {
  thread: Thread
  history: Turn[]
  config: SessionConfigOption[]
  stale?: boolean
  nativeUpdatedAt?: string | null
  replay?: ReturnType<typeof replayAcpHistory>
  historyHandoffs?: [HistoryHandoff | undefined, HistoryHandoff | undefined]
  active?: {
    turn: ReturnType<typeof createAcpTurn>
    transient?: true
    finished: AbortController
    interruption?: Promise<void>
    accept(): void
    permissions: Set<(outcome: RequestPermissionOutcome) => void>
  }
}

interface DraftCatalog {
  result: Promise<ModelCatalog>
  expiresAt: number
  sessionId?: string
  needsCleanup?: boolean
}

const emptyCatalog: ModelCatalog = { models: [], defaultModel: null, defaultReasoningEffort: null }
const mimeFor = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' } as const
const draftCatalogLifetime = 30_000
const sessionCacheLimit = 128
const stopConfirmationTimeout = 5_000

function selection(config: SessionConfigOption[], category: string, id: string) {
  return config.find((item) => item.type === 'select' && item.category === category)
    ?? config.find((item) => item.type === 'select' && item.id === id)
}

function values(option?: SessionConfigOption) {
  return option?.type === 'select' ? option.options.flatMap((item) => 'options' in item ? item.options : [item]) : []
}

function applyConfig(session: Session, config?: SessionConfigOption[] | null) {
  if (!config) return
  session.config = config
  const model = selection(config, 'model', 'model')
  const effort = selection(config, 'thought_level', 'effort')
  session.thread.model = model?.type === 'select' ? model.currentValue : undefined
  session.thread.reasoningEffort = effort?.type === 'select' ? effort.currentValue : undefined
}

function modelCatalog(config: SessionConfigOption[]): ModelCatalog {
  const model = selection(config, 'model', 'model')
  const effort = selection(config, 'thought_level', 'effort')
  if (model?.type !== 'select') return emptyCatalog
  return {
    defaultModel: model.currentValue,
    defaultReasoningEffort: effort?.type === 'select' ? effort.currentValue : null,
    models: values(model).map(({ value, name }) => ({
      model: value,
      displayName: name,
      reasoningEfforts: value === model.currentValue ? values(effort).map(({ value }) => value) : [],
    })),
  }
}

async function promptContent(message: MessageContent, image: boolean): Promise<ContentBlock[]> {
  const prompt: ContentBlock[] = [{ type: 'text', text: message.text }]
  if (image) {
    for (const path of message.imagePaths) {
      const mimeType = mimeFor[extname(path) as keyof typeof mimeFor]
      if (mimeType) prompt.push({ type: 'image', mimeType, data: (await readFile(path)).toString('base64') })
    }
  }
  return prompt
}

function threshold(cursor?: string) {
  if (!cursor) return Infinity
  if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) throw new AppError('invalidHistoryCursor')
  return Number(cursor)
}

function metaId(read: ((meta: Meta) => unknown) | undefined, meta: Meta) {
  const id = read?.(meta)
  return typeof id === 'string' ? id : undefined
}

function matchHistoryHandoffs(history: Turn[], handoffs: NonNullable<Session['historyHandoffs']>) {
  for (const handoff of handoffs) {
    if (!handoff) continue
    const messageId = 'user:' + handoff.agentMessageId
    const candidates = history.filter(({ messages }) => messages.some(({ id, role }) => role === 'user' && id === messageId))
    const turn = candidates.length === 1 ? candidates[0] : undefined
    handoff.replay = turn ? {
      turnId: handoff.turnId,
      rowId: turn.id,
      complete: !handoff.hasReply || turn.messages.some(({ role, text }) => role === 'assistant' && Boolean(text)),
    } : undefined
  }
}

export function createAcpBackend({
  backend, executable, cwd, uploadDir, listByDirectory = true, includeSession = () => true, userMessageIdFromMeta,
}: AcpBackendOptions): ThreadBackend & { stop(): Promise<void> } {
  let managed: (threadId: string) => boolean = () => false
  let emit: (event: BackendThreadEvent) => void = () => {}
  let disconnected = () => {}

  function withUserMessageId(update: SessionUpdate): SessionUpdate {
    if (update.sessionUpdate !== 'user_message_chunk' || update.messageId) return update
    const messageId = metaId(userMessageIdFromMeta?.update, update._meta)
    return messageId ? { ...update, messageId } : update
  }

  function summary({ sessionId, cwd, title, updatedAt }: SessionInfo): Thread {
    return { backend, id: sessionId, cwd, name: title, preview: '', updatedAt: Date.parse(updatedAt ?? '') || 0 }
  }

  function launch() {
    const sessions = new Map<string, Session>()
    const loads = new Map<string, Promise<Session>>()
    const draftCatalogs = new Map<string, DraftCatalog>()

    function onUpdate({ sessionId, update: received }: SessionNotification) {
      const session = sessions.get(sessionId)
      if (!session) return
      const update = withUserMessageId(received)
      if (update.sessionUpdate === 'config_option_update') applyConfig(session, update.configOptions)
      if (update.sessionUpdate === 'session_info_update') {
        const title = update.title
        if (title !== undefined && title !== session.thread.name) {
          session.thread.name = title
          if (managed(sessionId)) emit({ type: 'threadRenamed', threadId: sessionId, name: title })
        }
        if (update.updatedAt) session.thread.updatedAt = Date.parse(update.updatedAt) || session.thread.updatedAt
      }

      if (session.replay) {
        session.replay.apply(update)
      } else if (session.active && managed(sessionId)) {
        switch (update.sessionUpdate) {
          case 'user_message_chunk':
            session.active.turn.apply(update)
            session.active.accept()
            break
          case 'agent_message_chunk':
          case 'agent_thought_chunk':
          case 'tool_call':
          case 'tool_call_update':
          case 'plan': {
            const { turn } = session.active
            session.active.accept()
            turn.apply(update)
            emit({ type: 'turnUpdated', threadId: sessionId, turn: { id: turn.id, read: () => turn.snapshot('inProgress') } })
            break
          }
        }
      }
    }

    const client = startAcpClient(cwd, executable, {
      update: onUpdate,
      permission: async ({ sessionId, toolCall, options }, signal) => {
        const active = sessions.get(sessionId)?.active
        if (!active || !managed(sessionId) || signal.aborted || !options.length) return { outcome: { outcome: 'cancelled' } }
        active.accept()
        const activity = toolActivity(toolCall)
        const id = randomUUID()
        const common = {
          id, reason: activity.label,
          options: options.map(({ optionId, kind, name }) => ({ id: optionId, kind, label: name })),
        }
        const approval: Approval = activity.kind === 'files'
          ? { ...common, kind: 'changeFiles', changes: activity.details?.type === 'files' ? activity.details.changes : undefined }
          : activity.kind === 'command'
            ? { ...common, kind: 'runCommand', command: activity.details?.type === 'command' ? activity.details.command : undefined }
            : { ...common, kind: 'useTool' }
        const { promise, resolve } = Promise.withResolvers<RequestPermissionOutcome>()
        active.permissions.add(resolve)
        emit({
          type: 'approvalRequested', threadId: sessionId, itemId: toolCall.toolCallId, approval,
          respond(optionId) {
            resolve({ outcome: 'selected', optionId })
          },
        })
        const cancel = () => resolve({ outcome: 'cancelled' })
        signal.addEventListener('abort', cancel, { once: true })
        try {
          return { outcome: await promise }
        } finally {
          active.permissions.delete(resolve)
          signal.removeEventListener('abort', cancel)
          emit({ type: 'approvalResolved', threadId: sessionId, approvalId: id })
        }
      },
    })
    return { ...client, sessions, loads, draftCatalogs }
  }

  const process = lazyAgentProcess(launch, () => disconnected())
  type Process = Awaited<ReturnType<typeof process.get>>

  function rememberSession(connection: Process, session: Session) {
    const { id } = session.thread
    const { sessions } = connection
    sessions.delete(id)
    sessions.set(id, session)
    // A live runtime can still refer to local turn IDs and approval callbacks.
    for (const [candidate, cached] of sessions) {
      if (sessions.size <= sessionCacheLimit) break
      if (candidate !== id && !cached.active && !cached.replay && !managed(candidate)) sessions.delete(candidate)
    }
  }

  function newSession(connection: Process, workspace: string) {
    return connection.agent.request('session/new', { cwd: workspace, mcpServers: [] }, acpDeadline()).catch((error: unknown) => {
      if (error instanceof RequestError && error.code === -32000) {
        throw new Error(`Sign in to ${backendNames[backend]} CLI on the Code Inbox server`)
      }
      throw error
    })
  }

  async function draftModelCatalog(connection: Process, workspace: string) {
    // ACP returns the working directory's models in session/new. Only probe agents that can remove the session.
    const { sessionCapabilities } = await connection.ready
    if (!sessionCapabilities?.delete) return emptyCatalog
    const now = Date.now()
    for (const [directory, probe] of connection.draftCatalogs) {
      if (!probe.needsCleanup && probe.expiresAt <= now) connection.draftCatalogs.delete(directory)
    }
    const cached = connection.draftCatalogs.get(workspace)
    if (cached && cached.expiresAt > now) return cached.result

    async function removeProbe(probe: DraftCatalog) {
      if (probe.needsCleanup && probe.sessionId) {
        await connection.agent.request('session/delete', { sessionId: probe.sessionId }, acpDeadline())
        probe.needsCleanup = false
      }
    }

    const probe: DraftCatalog = {
      expiresAt: Infinity,
      sessionId: cached?.sessionId,
      needsCleanup: cached?.needsCleanup,
      result: Promise.resolve().then(async () => {
        await removeProbe(probe)
        const session = await newSession(connection, workspace)
        probe.sessionId = session.sessionId
        probe.needsCleanup = true
        await removeProbe(probe)
        probe.expiresAt = Date.now() + draftCatalogLifetime
        return modelCatalog(session.configOptions ?? [])
      }).catch((error: unknown) => {
        probe.expiresAt = 0
        throw error
      }),
    }
    connection.draftCatalogs.set(workspace, probe)
    return probe.result
  }

  async function listNative(connection: Process, workspace: string, cursor?: string) {
    const capabilities = await connection.ready
    if (!capabilities.sessionCapabilities?.list) throw new AppError('backendOperationUnsupported')
    // Native list requests and the temporary model session can overlap.
    const initialProbe = connection.draftCatalogs.get(workspace)
    const page = await connection.agent.request('session/list', {
      ...(listByDirectory && { cwd: workspace }), cursor,
    }, acpDeadline())
    const latestProbe = connection.draftCatalogs.get(workspace)
    if (latestProbe && !latestProbe.sessionId) await latestProbe.result.catch(() => {})
    return {
      sessions: page.sessions.filter((session) => session.cwd === workspace && includeSession(session)
        && session.sessionId !== initialProbe?.sessionId && session.sessionId !== latestProbe?.sessionId),
      nextCursor: page.nextCursor ?? null,
    }
  }

  async function* nativePages(connection: Process, workspace: string, cursor?: string) {
    const visited = new Set<string>()
    while (true) {
      if (cursor) {
        if (visited.has(cursor)) throw new Error('Agent returned a repeated session cursor')
        visited.add(cursor)
      }
      const page = await listNative(connection, workspace, cursor)
      yield { cursor, sessions: page.sessions }
      if (!page.nextCursor) return
      cursor = page.nextCursor
    }
  }

  async function findNative(connection: Process, workspace: string, id: string) {
    for await (const page of nativePages(connection, workspace)) {
      const match = page.sessions.find(({ sessionId }) => id === sessionId)
      if (match) return match
    }
    throw new AppError('threadNotFound', 404)
  }

  function updateNativeInfo(session: Session, info: SessionInfo) {
    if (!session.active && !session.replay) {
      if (!info.updatedAt || info.updatedAt !== session.nativeUpdatedAt) session.stale = true
      session.nativeUpdatedAt = info.updatedAt
    }
    const { name, updatedAt } = summary(info)
    if (name !== undefined) session.thread.name = name
    if (updatedAt) session.thread.updatedAt = updatedAt
  }

  function forgetSession(connection: Process, session: Session) {
    const { id } = session.thread
    if (connection.sessions.get(id) !== session || session.active) return
    connection.sessions.delete(id)
    emit({ type: 'placementChanged', threadId: id, action: 'delete' })
  }

  function isMissingSession(error: unknown, id: string) {
    if (!(error instanceof RequestError)) return false
    // OpenCode reports a missing session as Invalid params on session/load.
    return error.code === -32002 || (backend === 'opencode' && error.code === -32602
      && error.message === 'Invalid params: session not found: ' + id)
  }

  async function readSession(connection: Process, workspace: string, id: string, preferCached: boolean) {
    if (preferCached) return getSession(connection, workspace, id)
    const { loadSession, sessionCapabilities } = await connection.ready
    // A known session can be checked directly, even while its list entry is unavailable.
    if (loadSession) return getSession(connection, workspace, id, true)
    const existing = connection.sessions.get(id)
    if (!existing || existing.active || existing.thread.cwd !== workspace || !sessionCapabilities?.list) {
      return getSession(connection, workspace, id)
    }
    // Agents without replay support can only be checked through their native list.
    const info = await findNative(connection, workspace, id).catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'threadNotFound') forgetSession(connection, existing)
      throw error
    })
    updateNativeInfo(existing, info)
    return getSession(connection, workspace, id)
  }

  async function getSession(connection: Process, workspace: string, id: string, refresh = false): Promise<Session> {
    const { loadSession } = await connection.ready
    const existing = connection.sessions.get(id)
    if (existing && existing.thread.cwd !== workspace) throw new AppError('wrongWorkspace', 404)
    const key = workspace + '\0' + id
    const inflight = connection.loads.get(key)
    if (inflight) return inflight
    if (existing && (existing.active || !loadSession || (!refresh && !existing.stale))) {
      rememberSession(connection, existing)
      return existing
    }

    const load = (async () => {
      if (!loadSession) throw new AppError('backendOperationUnsupported')
      let session = existing
      if (!session) {
        const info = await findNative(connection, workspace, id)
        session = { thread: summary(info), history: [], config: [], nativeUpdatedAt: info.updatedAt }
      }
      const replay = replayAcpHistory(uploadDir)
      session.replay = replay
      rememberSession(connection, session)
      try {
        const result = await connection.agent.request('session/load', { sessionId: id, cwd: workspace, mcpServers: [] }, acpDeadline())
        session.history = replay.read()
        if (session.historyHandoffs) matchHistoryHandoffs(session.history, session.historyHandoffs)
        session.thread.preview ||= session.history[0]?.messages.find(({ role }) => role === 'user')?.text ?? ''
        applyConfig(session, result?.configOptions)
        session.stale = false
        return session
      } catch (error) {
        if (isMissingSession(error, id)) {
          if (existing) forgetSession(connection, existing)
          else connection.sessions.delete(id)
          throw new AppError('threadNotFound', 404)
        }
        if (!existing) connection.sessions.delete(id)
        throw error
      } finally {
        session.replay = undefined
      }
    })()
    connection.loads.set(key, load)
    try {
      return await load
    } finally {
      connection.loads.delete(key)
    }
  }

  function complete(
    session: Session, active: NonNullable<Session['active']>, status: Turn['status'], error?: string, stopReason?: TurnStopReason,
  ) {
    for (const resolve of active.permissions) resolve({ outcome: 'cancelled' })
    const { userMessageId: agentMessageId } = active.turn
    const turn: Turn = { ...active.turn.snapshot(status, error), ...(stopReason && { stopReason }),
      ...(active.transient && !agentMessageId && { unlinkedPreview: true }),
    }
    session.active = undefined
    if (active.transient) {
      session.stale = true
      const handoff: HistoryHandoff | undefined = agentMessageId ? {
        turnId: turn.id, agentMessageId,
        hasReply: turn.messages.some(({ role, text }) => role === 'assistant' && Boolean(text)),
      } : undefined
      session.historyHandoffs = [session.historyHandoffs?.[1], handoff]
    } else session.history.push(turn)
    session.thread.updatedAt = Date.now()
    emit({ type: 'turnCompleted', threadId: session.thread.id, turn: { id: turn.id, transient: active.transient, read: () => turn } })
  }

  return {
    listen(isManaged, listener, onDisconnect) {
      managed = isManaged
      emit = listener
      disconnected = onDisconnect
    },
    async models(workspace, _provider, threadId) {
      const connection = await process.get()
      return threadId
        ? modelCatalog((await getSession(connection, workspace, threadId)).config)
        : draftModelCatalog(connection, workspace)
    },
    async listThreads(workspace, cursor, archived) {
      if (archived) throw new AppError('backendOperationUnsupported')
      const connection = await process.get()
      const { loadSession, sessionCapabilities } = await connection.ready
      const canDelete = Boolean(sessionCapabilities?.delete)
      if (!sessionCapabilities?.list) {
        const data = Array.from(connection.sessions.values(), ({ thread }) => ({ ...thread }))
          .filter((thread) => thread.cwd === workspace)
          .sort((a, b) => b.updatedAt - a.updatedAt)
        return { data, nextCursor: null, canList: false, canDelete }
      }
      let sessions: SessionInfo[] = []
      let nextCursor: string | null = null
      for await (const page of nativePages(connection, workspace, cursor)) {
        if (!page.sessions.length) continue
        if (sessions.length) {
          // OpenCode can return a cursor on its last nonempty page. Expose only a cursor with visible rows.
          nextCursor = page.cursor ?? null
          break
        }
        sessions = page.sessions
      }
      return {
        data: sessions.map((info) => {
          const thread = summary(info)
          const known = connection.sessions.get(thread.id)
          if (!known) return loadSession ? thread : { ...thread, canOpen: false }
          updateNativeInfo(known, info)
          return { ...known.thread }
        }),
        nextCursor,
        canDelete,
      }
    },
    async readThread(workspace, threadId, { preferCached = false } = {}) {
      const connection = await process.get()
      const { loadSession, sessionCapabilities } = await connection.ready
      if (!loadSession && sessionCapabilities?.list && !connection.sessions.has(threadId)) {
        return { ...summary(await findNative(connection, workspace, threadId)), canOpen: false }
      }
      return { ...(await readSession(connection, workspace, threadId, preferCached)).thread }
    },
    async readHistory(workspace, threadId, cursor) {
      const end = threshold(cursor)
      const { history, historyHandoffs } = await getSession(await process.get(), workspace, threadId)
      const bound = Math.min(end, history.length)
      const start = Math.max(0, bound - threadHistoryPageSize)
      const data = history.slice(start, bound).reverse()
      const replays = historyHandoffs?.flatMap((handoff) => {
        const replay = handoff?.replay
        return replay && data.some(({ id }) => id === replay.rowId) ? [replay] : []
      })
      return { data, nextCursor: start ? String(start) : null, archived: false, replays: replays?.length ? replays : undefined }
    },
    async openThread(workspace, options, existing) {
      if (options.sandbox || options.approvalPolicy === 'never') throw new AppError('invalidApprovalPolicy')
      const connection = await process.get()
      const capabilities = await connection.ready
      const { agent } = connection
      let session: Session
      if (existing) {
        session = await getSession(connection, workspace, existing.id)
      } else {
        const result = await newSession(connection, workspace)
        session = { thread: summary({ sessionId: result.sessionId, cwd: workspace }), history: [], config: [] }
        applyConfig(session, result.configOptions)
        rememberSession(connection, session)
      }
      const thread = { ...session.thread }
      const threadId = thread.id

      async function selectSetting(category: string, id: string, value: string | undefined) {
        if (value === undefined) return
        const option = selection(session.config, category, id)
        if (option?.type === 'select' && option.currentValue === value) return
        if (!option || !values(option).some((entry) => entry.value === value)) {
          throw new AppError(category === 'model' ? 'invalidModel' : 'invalidReasoningEffort')
        }
        const config = await agent.request('session/set_config_option', { sessionId: threadId, configId: option.id, value }, acpDeadline())
        applyConfig(session, config.configOptions)
      }

      return {
        thread,
        discardUnstarted: !existing ? async () => {
          connection.sessions.delete(threadId)
          if (capabilities.sessionCapabilities?.delete) {
            await agent.request('session/delete', { sessionId: threadId }, acpDeadline())
          }
          emit({ type: 'placementChanged', threadId, action: 'delete' })
        } : undefined,
        async prepareTurn() {
          await selectSetting('model', 'model', options.model)
          await selectSetting('thought_level', 'effort', options.effort)
          Object.assign(thread, session.thread, { preview: thread.preview })
          return async (message, _onLateResponse, receiptId) => {
            const prompt = await promptContent(message, Boolean(capabilities.promptCapabilities?.image)).catch((error: unknown) => {
              throw new TurnStartRejected(error instanceof Error ? error : new Error(String(error)))
            })
            if (connection.signal.aborted) throw new TurnStartRejected(new Error('Agent process exited'))
            const id = 'acp-' + randomUUID()
            const input = readAgentAttachmentText(message.text, uploadDir)
            session.thread.preview ||= input.text || input.attachments?.join(', ') || ''
            const turn = createAcpTurn(id, uploadDir, { id: id + ':user', role: 'user', ...input })
            const acceptance = Promise.withResolvers<TurnSnapshot>()
            const transient: true | undefined = capabilities.loadSession ? true : undefined
            let accepted = false
            const active: NonNullable<Session['active']> = {
              turn,
              transient,
              finished: new AbortController(),
              permissions: new Set<(outcome: RequestPermissionOutcome) => void>(),
              accept() {
                if (accepted) return
                accepted = true
                const snapshot = { id, transient, read: () => turn.snapshot('inProgress') }
                emit({ type: 'turnStarted', threadId, turn: snapshot })
                acceptance.resolve(snapshot)
              },
            }
            session.active = active
            const response = agent.request('session/prompt', { sessionId: threadId, prompt })
            // This notification makes the request cancellable while the receipt remains pending.
            emit({ type: 'turnDispatched', threadId, turnId: id, receiptId })
            void response.then(
              ({ stopReason, _meta }) => {
                const userMessageId = metaId(userMessageIdFromMeta?.prompt, _meta)
                if (userMessageId) turn.linkUserMessage(userMessageId)
                active.accept()
                switch (stopReason) {
                  case 'end_turn': complete(session, active, 'completed'); break
                  case 'cancelled': complete(session, active, 'interrupted'); break
                  default: complete(session, active, 'failed', undefined, stopReason)
                }
              },
              (error: unknown) => {
                if (error instanceof RequestError && error.code === -32800) {
                  active.accept()
                  complete(session, active, 'interrupted')
                } else if (accepted) {
                  complete(session, active, 'failed', error instanceof Error ? error.message : String(error))
                } else {
                  session.active = undefined
                  session.stale = Boolean(capabilities.loadSession && capabilities.sessionCapabilities?.list)
                  emit({ type: 'turnWithdrawn', threadId, turnId: id })
                  if (error instanceof RequestError && [-32601, -32602, -32000, -32002].includes(error.code)) {
                    acceptance.reject(new TurnStartRejected(error))
                  } else {
                    acceptance.reject(new AppError('messageDeliveryUnknown', 502))
                  }
                }
              },
            ).catch(acceptance.reject).finally(() => active.finished.abort())
            return acceptance.promise
          }
        },
      }
    },
    async interruptTurn(threadId, turnId) {
      const connection = process.current()
      const active = connection?.sessions.get(threadId)?.active
      if (!connection || active?.turn.id !== turnId) return
      if (active.interruption) return active.interruption
      const deadline = new AbortController()
      const finished = once(active.finished.signal, 'abort', { signal: deadline.signal }).then(() => {})
      const notified = connection.agent.notify('session/cancel', { sessionId: threadId }).then(() => {
        for (const resolve of active.permissions) resolve({ outcome: 'cancelled' })
        return finished
      })
      const timeout = wait(stopConfirmationTimeout, undefined, { signal: deadline.signal, ref: false }).then(() => {
        throw new AppError('stopUnconfirmed', 502)
      })
      active.interruption = Promise.race([finished, notified, timeout]).finally(() => {
        deadline.abort()
        active.interruption = undefined
      })
      return active.interruption
    },
    async renameThread() {
      throw new AppError('backendOperationUnsupported')
    },
    async changeThread(threadId, action) {
      const connection = await process.get()
      const { sessionCapabilities } = await connection.ready
      if (action !== 'delete' || !sessionCapabilities?.delete) throw new AppError('backendOperationUnsupported')
      await connection.agent.request('session/delete', { sessionId: threadId }, acpDeadline())
      connection.sessions.delete(threadId)
    },
    stop: process.stop,
  }
}
