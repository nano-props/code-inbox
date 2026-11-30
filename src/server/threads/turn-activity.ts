import type { ActivityDetails, ActivityItem, ActivityStatus, FileChange, TurnActivity } from '#/shared/threads.ts'

export interface CodexFileChange {
  path: string
  kind: { type: FileChange['kind']; move_path?: string | null }
}

export interface CodexActivityItem {
  id: string
  type: string
  summary?: string[]
  status?: string
  command?: string | null
  cwd?: string | null
  commandActions?: { type: string; path?: string | null }[]
  changes?: CodexFileChange[]
  tool?: string
}

const maxItems = 40
const maxSections = 16
const maxSectionLength = 6000
const maxCommandLength = 16_384
const maxFiles = 100

export function readFileChanges(changes: CodexFileChange[]): FileChange[] {
  return changes.map(({ path, kind }) => ({ path, kind: kind.type, movePath: kind.move_path ?? undefined }))
}

export function readActivityItem(item: CodexActivityItem, fallback: ActivityStatus): ActivityItem | undefined {
  const { id } = item
  const status = item.status === 'inProgress' || item.status === 'completed'
    || item.status === 'failed' || item.status === 'declined' ? item.status : fallback
  switch (item.type) {
    case 'reasoning':
      return item.summary?.some(Boolean) ? {
        id, kind: 'summary', sections: item.summary.slice(0, maxSections).map((text) => text.slice(0, maxSectionLength)),
      } : undefined
    case 'commandExecution': {
      const actions = item.commandActions ?? []
      const isRead = actions.length > 0 && actions.every((action) => action.type === 'read')
      const paths = isRead ? [...new Set(actions.flatMap((action) => action.path ? [action.path] : []))] : []
      const details: ActivityDetails | undefined = item.command || paths.length ? {
        type: 'command',
        command: item.command ? item.command.slice(0, maxCommandLength) : undefined,
        cwd: item.cwd ?? undefined,
        truncated: item.command && item.command.length > maxCommandLength ? true : undefined,
        reads: paths.length ? { paths: paths.slice(0, maxFiles), total: paths.length } : undefined,
      } : undefined
      if (isRead) return { id, kind: 'read', status, details }
      const action = actions.length === 1 ? actions[0] : undefined
      if (action?.type === 'listFiles' || action?.type === 'search') {
        return { id, kind: action.type === 'listFiles' ? 'list' : 'search', status, label: action.path?.slice(0, 200), details }
      }
      return { id, kind: 'command', status, details }
    }
    case 'fileChange':
      return {
        id, kind: 'files', status, details: item.changes?.length ? {
          type: 'files',
          changes: readFileChanges(item.changes.slice(0, maxFiles)),
          total: item.changes.length,
        } : undefined,
      }
    case 'mcpToolCall':
    case 'dynamicToolCall':
      return { id, kind: 'tool', status, label: item.tool?.slice(0, 200) }
    case 'webSearch':
      return { id, kind: 'webSearch', status }
    case 'collabAgentToolCall':
      return { id, kind: 'agent', status }
  }
}

export function mergeActivity(previous?: TurnActivity, incoming?: TurnActivity): TurnActivity | undefined {
  if (!previous) return incoming
  if (!incoming) return previous
  const items = new Map(previous.items.map((item) => [item.id, item]))
  for (const item of incoming.items) {
    const earlier = items.get(item.id)
    if (item.kind === 'summary' || !earlier || earlier.kind === 'summary') {
      items.set(item.id, item)
      continue
    }
    let details = item.details ?? earlier.details
    if (details?.type === 'command' && earlier.details?.type === 'command') {
      details = {
        ...details,
        command: details.command ?? earlier.details.command,
        cwd: details.cwd ?? earlier.details.cwd,
        truncated: details.command ? details.truncated : earlier.details.truncated,
        reads: details.reads ?? earlier.details.reads,
      }
    }
    const sameCommand = details?.type === 'command' && earlier.details?.type === 'command'
    items.set(item.id, {
      ...item,
      kind: sameCommand && item.kind === 'command' ? earlier.kind : item.kind,
      label: item.label ?? (sameCommand ? earlier.label : undefined),
      details,
    })
  }
  return {
    items: Array.from(items.values()).slice(-maxItems),
    plan: incoming.plan ?? previous.plan,
  }
}

export function activityFromItems(items: CodexActivityItem[], fallback: ActivityStatus): TurnActivity | undefined {
  const activity = items.flatMap((item) => readActivityItem(item, fallback) ?? []).slice(-maxItems)
  if (activity.length) return { items: activity }
}

export function appendSummary(activity: TurnActivity | undefined, id: string, index: number, delta: string) {
  if (!Number.isInteger(index) || index < 0 || index >= maxSections || !delta) return activity
  const item = activity?.items.find((entry) => entry.id === id)
  const sections = item?.kind === 'summary' ? [...item.sections] : []
  const prefix = sections[index] ?? ''
  if (prefix.length >= maxSectionLength) return activity
  while (sections.length <= index) sections.push('')
  sections[index] = (prefix + delta).slice(0, maxSectionLength)
  return mergeActivity(activity, { items: [{ id, kind: 'summary', sections }] })
}
