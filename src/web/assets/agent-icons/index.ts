import type { BackendId } from '#/shared/backends.ts'
import codex from './codex.svg?no-inline'
import devin from './devin.svg?no-inline'
import opencode from './opencode.svg?no-inline'

// These SVGs come from https://github.com/agentclientprotocol/registry/
// at commit 92b4e7a5588374a03fbd6ea7de29026cf8461462.
// For each new agent, copy its icon.svg from the ACP Registry and record its
// upstream path and revision here.
export const agentIcons = {
  codex, // codex-acp/icon.svg
  opencode, // opencode/icon.svg
  devin, // devin/icon.svg
} satisfies Record<BackendId, string>
