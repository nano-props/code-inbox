import { Server } from 'node:http'
import { resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from '#/server/app.ts'
import { openAttachmentStore } from '#/server/attachments.ts'
import { inboxAuth } from '#/server/auth.ts'
import { getBuildInfo } from '#/server/build-info.ts'
import { startCodex } from '#/server/codex.ts'
import { loadServerConfig } from '#/server/config.ts'
import { conversations } from '#/server/conversations.ts'
import { loadLoginPassword } from '#/server/login-password.ts'
import { openWorkspaces } from '#/server/workspaces.ts'

export async function startServer() {
  const {
    host, port, workspace, dataDir, attachmentStorageBytes, webRoot, pinWorkspace, loginPassword,
  } = await loadServerConfig()
  const registry = await openWorkspaces(dataDir, workspace, pinWorkspace)
  const { password, generated: generatedPassword } = await loadLoginPassword(dataDir, loginPassword)
  const buildInfo = await getBuildInfo()
  const auth = inboxAuth(password)
  const attachments = await openAttachmentStore(resolve(dataDir, 'uploads'), attachmentStorageBytes)
  const codex = startCodex(workspace)
  const chat = conversations(codex, attachments)

  const shutdown = new AbortController()
  let server: ReturnType<typeof serve> | undefined

  async function stop() {
    if (shutdown.signal.aborted) return
    shutdown.abort()
    server?.close()
    if (server instanceof Server) server.closeAllConnections()
    await codex.stop()
  }

  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())

  try {
    await codex.initialize()
  } catch (error) {
    if (!shutdown.signal.aborted) {
      console.error('Could not start Codex App Server:', error)
      process.exitCode = 1
      await stop()
    }
  }

  if (shutdown.signal.aborted) return

  void codex.done.then(() => {
    if (shutdown.signal.aborted) return
    console.error('Codex App Server exited unexpectedly')
    process.exitCode = 1
    void stop()
  })

  const app = createApp({ auth, chat, registry, buildInfo, webRoot, shutdownSignal: shutdown.signal })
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
