import { Server } from 'node:http'
import { resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from '#/server/app.ts'
import { openAttachmentStore } from '#/server/threads/message-attachments.ts'
import { createSessionAuth } from '#/server/sessions/session-auth.ts'
import { getBuildInfo } from '#/server/startup/build-info.ts'
import { findAgentExecutable } from '#/server/threads/agent-process.ts'
import { createAcpBackend } from '#/server/threads/acp/acp-backend.ts'
import { devinUserMessageIdFromMeta } from '#/server/startup/agent-quirks.ts'
import { createCodexClient } from '#/server/threads/codex-client.ts'
import { loadServerConfig } from '#/server/startup/config.ts'
import { createCodexBackend } from '#/server/threads/codex-backend.ts'
import { createThreadService } from '#/server/threads/thread-service.ts'
import { loadLoginPassword } from '#/server/sessions/login-password.ts'
import type { BackendId } from '#/shared/backends.ts'
import type { ThreadService } from '#/server/threads/thread-service.ts'
import { openWorkspaces } from '#/server/workspaces/registry.ts'

export async function startServer() {
  const {
    host, port, workspace, dataDir, attachmentStorageBytes, webRoot, pinWorkspace, loginPassword, executables,
  } = await loadServerConfig()
  const registry = await openWorkspaces(dataDir, workspace, pinWorkspace)
  const { password, generated: generatedPassword } = await loadLoginPassword(dataDir, loginPassword)
  const buildInfo = await getBuildInfo()
  const sessionAuth = createSessionAuth(password)
  const attachments = await openAttachmentStore(resolve(dataDir, 'uploads'), attachmentStorageBytes)
  const codex = createCodexClient(workspace, executables.codex)
  const opencode = createAcpBackend({
    backend: 'opencode', executable: executables.opencode, cwd: workspace, uploadDir: attachments.directory,
    includeSession: (session) => !session._meta?.['opencode/child-session'],
  })
  const devin = createAcpBackend({
    backend: 'devin', executable: executables.devin, cwd: workspace, uploadDir: attachments.directory,
    listByDirectory: false,
    userMessageIdFromMeta: devinUserMessageIdFromMeta,
  })
  const threadServices = new Map<BackendId, ThreadService>([
    ['codex', createThreadService(createCodexBackend(codex, attachments.directory), attachments)],
    ['opencode', createThreadService(opencode, attachments)],
    ['devin', createThreadService(devin, attachments)],
  ])

  const shutdown = new AbortController()
  let server: ReturnType<typeof serve> | undefined

  async function stop() {
    if (shutdown.signal.aborted) return
    shutdown.abort()
    server?.close()
    if (server instanceof Server) server.closeAllConnections()
    await Promise.all([codex.stop(), opencode.stop(), devin.stop()])
  }

  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())

  const app = createApp({
    sessionAuth, threadServices, registry, buildInfo, webRoot, shutdownSignal: shutdown.signal,
    isBackendInstalled: (backend) => Boolean(findAgentExecutable(executables[backend], workspace)),
  })
  server = serve({ hostname: host, port, fetch: app.fetch }, () => {
    console.log(`code-inbox listening on http://${host}:${port} · ${workspace}`)
    if (generatedPassword) console.log(`Generated login password: ${password}`)
  })
  server.once('error', (error) => {
    console.error(error)
    process.exitCode = 1
    void stop()
  })
}
