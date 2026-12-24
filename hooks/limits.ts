import type { SessionRateLimit } from 'claude-code'

import type { Limit, Warned } from '../types'

export type Reset = { at: number; kind: string }

// A window's reset is read to within a few minutes from one reading to the next.
const SAME_WINDOW_MS = 10 * 60_000

const HOUR_MS = 60 * 60_000
const SPANS = { five_hour: 5 * HOUR_MS, seven_day: 7 * 24 * HOUR_MS } as const

// An account has one window of a kind at a time, the next beginning where the
// last one ended: two that overlap are two accounts'. The engine tells a mod
// nothing more of whose a reading is.
export function isSameAccount(a: readonly Limit[], b: readonly Limit[]): boolean {
  const resetOf = (list: readonly Limit[], kind: string) => Date.parse(list.find(limit => limit.kind === kind)?.resetsAt ?? '')
  return !Object.entries(SPANS).some(([kind, span]) => {
    const apart = Math.abs(resetOf(a, kind) - resetOf(b, kind))
    return apart > SAME_WINDOW_MS && apart < span * 0.8
  })
}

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

// Past the person's cap on the week at the time `at`: the share used, else
// null. A week that has reset by then starts anew.
export function overCap(list: readonly Limit[], cap: number | null, at: number): number | null {
  const week = list.find(limit => limit.kind === 'seven_day')
  if (cap === null || week === undefined || Date.parse(week.resetsAt ?? '') <= at) return null
  const used = Math.round(week.percentUsed)
  return used >= cap ? used : null
}

// A window later than the one known: the engine reports no change when the new
// one happens to stand at the same percent.
export const hasNewWindow = (own: readonly Limit[], known: readonly Limit[]) =>
  own.some(({ kind, resetsAt }) => {
    const before = known.find(limit => limit.kind === kind)?.resetsAt
    return before !== undefined && Date.parse(resetsAt ?? '') - Date.parse(before) > SAME_WINDOW_MS
  })

export type Near = { kind: string; percent: number; resetsAt: number; level: number }

// From which share of a limit Claude is told of it, and told again: a good deal
// of work still fits in the rest, and in a week's rest more than in a window's.
// What is left of a window at its last step is for bringing the work to a pause.
const NEAR = [90, 96]
const NEAR_WEEK = [95, 98]
export const isLastStep = ({ kind, level }: { kind: string; level: number }) => kind === 'five_hour' && level === NEAR.length

// The limits running out now, the session window first.
export function nearLimits(list: readonly Limit[], t: number): Near[] {
  const near: Near[] = []
  for (const { kind, percentUsed, resetsAt } of list) {
    const steps = kind === 'five_hour' ? NEAR : kind.startsWith('seven_day') ? NEAR_WEEK : []
    const percent = Math.round(percentUsed)
    const level = steps.filter(step => percent >= step).length
    const at = Date.parse(resetsAt ?? '')
    if (level > 0 && at > t) near.push({ kind, percent, resetsAt: at, level })
  }
  return near.sort((a, b) => Number(b.kind === 'five_hour') - Number(a.kind === 'five_hour'))
}

// Whether one of them has come nearer than Claude was told.
export const isNews = (near: readonly Near[], told: Warned): boolean =>
  near.some(({ kind, level, resetsAt }) => {
    const before = told[kind]
    return before === undefined || Math.abs(before.resetsAt - resetsAt) > SAME_WINDOW_MS || level > before.level
  })

export const warnedOf = (near: readonly Near[]): Warned =>
  Object.fromEntries(near.map(({ kind, level, resetsAt }) => [kind, { level, resetsAt }]))
