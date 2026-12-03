import { createInterface } from 'node:readline'
import { execa } from 'execa'
import { agentExecutable, lazyAgentProcess } from '#/server/threads/agent-process.ts'
import { readPackageMetadata } from '#/server/startup/build-info.ts'

interface Packet {
  id?: string | number
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class CodexRequestError extends Error {}
export type CodexResponse<T> = { result: T } | { error: CodexRequestError }

function startCodexProcess(cwd: string, executable: string, listeners: Set<(message: Packet) => void>) {
  const child = execa(agentExecutable(executable, cwd), ['app-server', '--listen', 'stdio://'], {
    cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
    buffer: false,
    reject: false,
    forceKillAfterDelay: 4000,
  })
  const pending = new Map<number, PendingRequest>()
  const lateResponses = new Map<number, (message: Packet) => void>()
  let nextId = 0
  let closed = false

  const done = child.then((result) => {
    closed = true
    for (const request of pending.values()) {
      clearTimeout(request.timer)
      request.reject(new Error('Codex App Server exited'))
    }
    pending.clear()
    lateResponses.clear()
    return result
  })

  child.stdin.on('error', () => {
    // Execa reports startup and process failures through its result.
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message: Packet
    try {
      message = JSON.parse(line)
    } catch {
      console.error('Codex App Server sent invalid JSON')
      return
    }
    if (message.method) {
      for (const listener of listeners) listener(message)
      return
    }
    if (typeof message.id !== 'number') return
    const request = pending.get(message.id)
    if (!request) {
      const receive = lateResponses.get(message.id)
      lateResponses.delete(message.id)
      receive?.(message)
      return
    }
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.error) request.reject(new CodexRequestError(message.error.message))
    else request.resolve(message.result)
  })

  function write(packet: Packet) {
    if (closed || child.stdin.destroyed) throw new Error('Codex App Server is unavailable')
    child.stdin.write(JSON.stringify(packet) + '\n')
  }

  function request<T>(method: string, params: object, onLateResponse?: (response: CodexResponse<T>) => void): Promise<T> {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        if (onLateResponse) {
          lateResponses.set(id, ({ error, result }) => {
            onLateResponse(error ? { error: new CodexRequestError(error.message) } : { result: result as T })
          })
          if (lateResponses.size > 256) {
            const oldest = lateResponses.keys().next()
            if (!oldest.done) lateResponses.delete(oldest.value)
          }
        }
        reject(new Error(`Codex did not respond to ${method}`))
      }, 30_000)
      pending.set(id, { resolve: (value) => resolve(value as T), reject, timer })
      try {
        write({ id, method, params })
      } catch (error) {
        clearTimeout(timer)
        pending.delete(id)
        reject(error)
      }
    })
  }

  async function initialize() {
    const { version } = await readPackageMetadata()
    await request('initialize', {
      clientInfo: { name: 'code_inbox', title: 'code-inbox', version },
    })
    write({ method: 'initialized' })
  }

  async function stop() {
    if (!closed) {
      child.stdin.end()
      child.kill('SIGTERM')
    }
    await done
  }

  return { request, ready: initialize(), stop, done, reply: write }
}

export function createCodexClient(cwd: string, executable: string) {
  const listeners = new Set<(message: Packet) => void>()
  const disconnectListeners = new Set<() => void>()
  const process = lazyAgentProcess(
    () => startCodexProcess(cwd, executable, listeners),
    () => { for (const listener of disconnectListeners) listener() },
  )

  return {
    listeners,
    disconnectListeners,
    async request<T>(method: string, params: object, onLateResponse?: (response: CodexResponse<T>) => void) {
      return (await process.get()).request<T>(method, params, onLateResponse)
    },
    reply(packet: Packet) {
      process.current()?.reply(packet)
    },
    stop: process.stop,
  }
}

export type Codex = ReturnType<typeof createCodexClient>
