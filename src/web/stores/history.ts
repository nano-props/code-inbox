import type { Turn } from '../../shared/chat.ts'

export interface HistoryWindow {
  turns: Turn[]
  nextCursor: string | null
}

// Both windows are chronological. An overlap connects the fetched page to the
// loaded older pages and their cursor. A disjoint page starts a new window.
export function mergeLatest(current: HistoryWindow, latest: HistoryWindow, keepLiveTail: boolean): HistoryWindow {
  if (!latest.turns.length) return keepLiveTail ? current : latest

  const positions = new Map(current.turns.map((turn, index) => [turn.id, index]))
  const firstOverlap = latest.turns.find((turn) => positions.has(turn.id))
  if (!firstOverlap) return latest

  const older = positions.get(firstOverlap.id) ?? 0
  const newer = positions.get(latest.turns[latest.turns.length - 1].id)
  const tail = keepLiveTail && newer !== undefined ? current.turns.slice(newer + 1) : []
  return {
    turns: [...current.turns.slice(0, older), ...latest.turns, ...tail],
    nextCursor: older > 0 ? current.nextCursor : latest.nextCursor,
  }
}
