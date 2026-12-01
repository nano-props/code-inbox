import type { TurnActivity } from '#/shared/threads.ts'

export const maxItems = 40
export const maxSections = 16
export const maxSectionLength = 6000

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
