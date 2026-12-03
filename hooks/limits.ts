import type { SessionRateLimit } from 'claude-code'

import type { Limit } from '../types'

export type Reset = { at: number; kind: string }

export const plain = (list: readonly SessionRateLimit[]): Limit[] =>
  list.map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt }))

// What the band shows as 100% is spent.
export const isSpent = (limit: Limit) => Math.round(limit.percentUsed) >= 100

// A limit that is spent and not yet reset: a message sent now would only be
// refused, so it waits for the latest such reset instead.
export function spentUntil(list: readonly Limit[], t: number): Reset | null {
  let last: Reset | null = null
  for (const limit of list) {
    const at = Date.parse(limit.resetsAt ?? '')
    if (isSpent(limit) && at > t && (last === null || at > last.at)) last = { at, kind: limit.kind }
  }
  return last
}

// "After the reset": when the session window resets, unless a spent limit
// (the week at 100%, say) holds every message past its own reset, which the
// session window's would not lift.
export function nextReset(list: readonly Limit[], t: number): Reset | null {
  const spent = spentUntil(list, t)
  if (spent !== null) return spent
  const at = Date.parse(list.find(limit => limit.kind === 'five_hour')?.resetsAt ?? '')
  return at > t ? { at, kind: 'five_hour' } : null
}

// How much of the week is used, as the band's "Неделя" shows it.
export function weekUsed(list: readonly Limit[]): number | null {
  const week = list.find(limit => limit.kind === 'seven_day')
  return week === undefined ? null : week.percentUsed
}

// Past the person's cap on the week: the share used, else null.
export function overCap(list: readonly Limit[], cap: number | null): number | null {
  const week = weekUsed(list)
  return cap !== null && week !== null && Math.round(week) >= cap ? Math.round(week) : null
}
