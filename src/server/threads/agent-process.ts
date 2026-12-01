interface AgentProcess {
  ready: Promise<unknown>
  done: Promise<unknown>
  stop(): Promise<void>
}

export function lazyAgentProcess<T extends AgentProcess>(start: () => T, onDisconnect?: () => void) {
  let current: { process: T; ready: Promise<T> } | undefined
  let stopped = false

  async function get() {
    if (stopped) throw new Error('Agent processes are shutting down')
    if (!current) {
      const process = start()
      let initialized = false
      const entry = {
        process,
        ready: process.ready.then(() => {
          initialized = true
          return process
        }, async (error: unknown) => {
          await process.stop()
          throw error
        }),
      }
      current = entry
      void process.done.then(() => {
        if (current !== entry) return
        current = undefined
        if (initialized && !stopped) onDisconnect?.()
      })
    }
    return current.ready
  }

  async function stop() {
    stopped = true
    await current?.process.stop()
  }

  return { get, stop, current: () => current?.process }
}

export function findAgentExecutable(executable: string, cwd: string) {
  return Bun.which(executable, { cwd })
}

export function agentExecutable(executable: string, cwd: string) {
  const resolved = findAgentExecutable(executable, cwd)
  if (!resolved) throw new Error(`Agent executable not found: ${executable}`)
  return resolved
}
