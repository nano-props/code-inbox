import { Readable, Writable } from 'node:stream'
import { execa } from 'execa'
import { client, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk/unstable'
import type { RequestPermissionRequest, RequestPermissionResponse, SessionNotification } from '@agentclientprotocol/sdk/unstable'
import { agentExecutable } from '#/server/threads/agent-process.ts'
import { readPackageMetadata } from '#/server/startup/build-info.ts'

interface AcpHandlers {
  update(notification: SessionNotification): void
  permission(request: RequestPermissionRequest, signal: AbortSignal): RequestPermissionResponse | Promise<RequestPermissionResponse>
}

export const acpDeadline = () => ({ cancellationSignal: AbortSignal.timeout(15_000), stopWaitingOnCancel: true })

export function startAcpClient(cwd: string, executable: string, handlers: AcpHandlers) {
  const child = execa(agentExecutable(executable, cwd), ['acp'], {
    cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
    buffer: false,
    reject: false,
    forceKillAfterDelay: 4000,
  })
  child.stdin.on('error', () => {})
  // Node and Bun expose the same web streams with different TypeScript declarations.
  const input = Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
  const connection = client({ name: 'code-inbox' })
    .onNotification('session/update', ({ params }) => handlers.update(params))
    .onRequest('session/request_permission', ({ params, signal }) => handlers.permission(params, signal))
    .connect(ndJsonStream(Writable.toWeb(child.stdin), input, { maxMessageBytes: 32 * 1024 * 1024 }))

  let shutdownTimer: ReturnType<typeof setTimeout> | undefined
  let stopping = false
  const done = child.then((result) => {
    stopping = true
    clearTimeout(shutdownTimer)
    connection.close(new Error(`Agent process exited: ${executable}`))
    return result
  })
  void connection.closed.then(stop)

  const ready = readPackageMetadata().then(async ({ version }) => {
    const result = await connection.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: 'code-inbox', title: 'Code Inbox', version },
      clientCapabilities: {},
    }, acpDeadline())
    if (result.protocolVersion !== PROTOCOL_VERSION) throw new Error(`Unsupported ACP version: ${result.protocolVersion}`)
    return result.agentCapabilities ?? {}
  })

  async function stop() {
    if (!stopping) {
      stopping = true
      child.stdin.end()
      shutdownTimer = setTimeout(() => child.kill('SIGTERM'), 1500)
      shutdownTimer.unref()
    }
    await done
  }

  return { agent: connection.agent, signal: connection.signal, ready, done, stop }
}
