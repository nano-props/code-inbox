import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { workspacePath } from '#/server/workspaces/registry.ts'

export async function loadServerConfig() {
  const env = process.env
  const host = env.INBOX_HOST || '127.0.0.1'
  const portInput = (env.INBOX_PORT || '4310').trim()
  const port = Number(portInput)
  if (!/^\d+$/.test(portInput) || port < 1 || port > 65535) {
    throw new Error('Port must be an integer from 1 to 65535 (--port or INBOX_PORT)')
  }

  const workspaceInput = env.INBOX_WORKSPACE
  const workspace = await workspacePath(workspaceInput || process.cwd())
  const dataDir = resolve(env.INBOX_DATA_DIR || resolve(homedir(), '.code-inbox'))
  const attachmentStorageMiB = Number(env.INBOX_ATTACHMENT_STORAGE_MIB ?? '1024')
  const attachmentStorageBytes = attachmentStorageMiB * 1024 * 1024
  if (!Number.isInteger(attachmentStorageMiB) || attachmentStorageMiB < 1 || !Number.isSafeInteger(attachmentStorageBytes)) {
    throw new Error('Invalid INBOX_ATTACHMENT_STORAGE_MIB')
  }

  // Bun mounts an embedded directory under its basename in the compiled executable.
  const webRoot = resolve(import.meta.dirname, Bun.embeddedFiles.length ? 'web' : '../../../dist/web')

  return {
    host, port, workspace, dataDir, attachmentStorageBytes, webRoot,
    pinWorkspace: Boolean(workspaceInput),
    loginPassword: env.INBOX_PASSWORD,
    executables: {
      codex: env.INBOX_CODEX_BIN || 'codex',
      opencode: env.INBOX_OPENCODE_BIN || 'opencode',
      devin: env.INBOX_DEVIN_BIN || 'devin',
    },
  }
}
