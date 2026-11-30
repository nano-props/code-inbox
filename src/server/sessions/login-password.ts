import { randomBytes, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function loadLoginPassword(dataDir: string, configuredPassword: string | undefined) {
  if (configuredPassword) return { password: configuredPassword, generated: false }

  const filename = join(dataDir, 'password')
  async function readPassword() {
    const password = (await readFile(filename, 'utf8')).trim()
    if (!password) throw new Error('Empty login password file: ' + filename)
    return password
  }

  try {
    return { password: await readPassword(), generated: false }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }

  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const password = randomBytes(24).toString('base64url')
  const temp = filename + '.' + randomUUID()
  try {
    await writeFile(temp, password + '\n', { mode: 0o600, flag: 'wx' })
    // Publish the complete file without replacing a password another process saved first.
    try {
      await link(temp, filename)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      return { password: await readPassword(), generated: false }
    }
    return { password, generated: true }
  } finally {
    await rm(temp, { force: true })
  }
}
