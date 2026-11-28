import type { ActivityItem, ActivityStatus, TurnActivity } from '../shared/chat.ts'

export interface CodexActivityItem {
  id: string
  type: string
  summary?: string[]
  status?: string
  commandActions?: { type: string; path?: string | null }[]
  tool?: string
}

const maxItems = 40
const maxSections = 16
const maxSectionLength = 6000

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
      const action = item.commandActions?.length === 1 ? item.commandActions[0] : undefined
      if (action?.type === 'read' || action?.type === 'listFiles' || action?.type === 'search') {
        return { id, kind: action.type === 'listFiles' ? 'list' : action.type, status, label: action.path?.slice(0, 200) }
      }
      return { id, kind: 'command', status }
    }
    case 'fileChange':
      return { id, kind: 'files', status }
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
  for (const item of incoming.items) items.set(item.id, item)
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
