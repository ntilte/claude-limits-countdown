import { atom, read, update } from 'claude-code'
import type { EngineInterface, TurnUsage } from 'claude-code'

import type { Limit, Spent, Unsaved } from '../types'
import { MIN_MS } from './state'

const NOTHING: Unsaved = { usd: 0, tokens: 0, fresh: 0 }
const costSeen = atom({ plugin: 'limits-countdown', key: 'costSeen' } as const, null)
const unsaved = atom({ plugin: 'limits-countdown', key: 'unsaved' } as const, NOTHING)
const spent = atom({ plugin: 'limits-countdown', key: 'spent' } as const, [])

const STORED = 'spent'
const WEEK_MS = 7 * 24 * 60 * MIN_MS
// A window's reset is read to within a few minutes from one reading to the next.
const SAME_RESET_MS = 10 * MIN_MS
const KINDS = ['five_hour', 'seven_day'] as const
const KEPT = { five_hour: 40, seven_day: 12 } as const
// The windows the usual size is taken from, and the fewest that will do.
const COMPARED = 12
const NEEDED = { five_hour: 3, seven_day: 1 } as const
// Percent are whole, so a size is worth reading only over a good many of them.
const ENOUGH = { five_hour: 20, seven_day: 10 } as const
const ENOUGH_TO_SHOW = 3
// Counting begun later in a window than this missed the chats already at work.
const LATE_START = 50
// One and the same limit is seen to come out a fifth more or less from window to
// window, and now and then by two fifths: only what is past that is news.
const GREW = 1.5
const SHRANK = 0.65
export const isUsual = (ratio: number) => ratio > 0.8 && ratio < 1.25
// Within a window the percent only grow, but for a limit raised in its middle.
const DROP = 10

const isNear = (a: number, b: number) => Math.abs(a - b) <= SAME_RESET_MS
// An account's week always resets at the same hour of the same day.
const isSameWeekday = (a: number, b: number) => {
  const apart = Math.abs(a - b) % WEEK_MS
  return Math.min(apart, WEEK_MS - apart) <= SAME_RESET_MS
}
const limitOf = (list: readonly Limit[], kind: string) => list.find(limit => limit.kind === kind)
const resetOf = (list: readonly Limit[], kind: string) => Date.parse(limitOf(list, kind)?.resetsAt ?? '')

// The window of the kind that the limits on the screen are in.
export const windowOf = (list: readonly Spent[], limits: readonly Limit[], kind: string): Spent | undefined =>
  list.find(each => each.kind === kind && isNear(each.resetsAt, resetOf(limits, kind)))

// What went since the last save goes to the windows it was spent in. Counting
// begins with the first reading of a window: what had been spent of it before
// is not known.
export function record(list: readonly Spent[], own: readonly Limit[], more: Unsaved, t: number): Spent[] {
  const next = [...list]
  for (const kind of KINDS) {
    const resetsAt = resetOf(own, kind)
    const percent = Math.round(limitOf(own, kind)?.percentUsed ?? 0)
    if (!(resetsAt > t)) continue
    const known = windowOf(next, own, kind)
    if (known === undefined || known.to - percent > DROP) {
      next.unshift({ kind, resetsAt, week: resetOf(own, 'seven_day') || 0, from: percent, to: percent, ...NOTHING })
    } else if (known.to < 100) {
      next[next.indexOf(known)] = {
        ...known,
        to: Math.max(known.to, percent),
        usd: known.usd + more.usd,
        tokens: known.tokens + more.tokens,
        fresh: known.fresh + more.fresh,
      }
    }
  }
  return KINDS.flatMap(kind => next.filter(each => each.kind === kind).slice(0, KEPT[kind]))
}

const pointsOf = (window: Spent) => window.to - window.from

// The whole limit in dollars at the API's prices. Tokens alone would not do: one
// read again from the cache costs a tenth of a new one or less, and the limits
// count them much the same way.
export const sizeOf = (window: Spent): number | null =>
  pointsOf(window) >= ENOUGH[window.kind as 'five_hour'] && window.from <= LATE_START && window.usd > 0
    ? (window.usd / pointsOf(window)) * 100
    : null

// The windows of the same limit before this one, the latest first.
const before = (list: readonly Spent[], window: Spent): Spent[] =>
  list.slice(list.indexOf(window) + 1).filter(each => each.kind === window.kind && isSameWeekday(each.week, window.week))

export const sizesBefore = (list: readonly Spent[], window: Spent): number[] =>
  before(list, window).flatMap(each => sizeOf(each) ?? []).slice(0, COMPARED)

// How many more windows it takes to know the usual size.
export const windowsToCompare = (list: readonly Spent[], window: Spent): number =>
  Math.max(0, NEEDED[window.kind as 'five_hour'] - sizesBefore(list, window).length)

export function usualOf(list: readonly Spent[], window: Spent): number | null {
  const sizes = sizesBefore(list, window).sort((a, b) => a - b)
  if (sizes.length < NEEDED[window.kind as 'five_hour']) return null
  const middle = sizes.length >> 1
  return sizes.length % 2 === 1 ? (sizes[middle] ?? null) : ((sizes[middle - 1] ?? 0) + (sizes[middle] ?? 0)) / 2
}

// How many times the usual size this window is; null while that is not known.
export function ratioOf(list: readonly Spent[], window: Spent): number | null {
  const size = sizeOf(window)
  const usual = usualOf(list, window)
  return size === null || usual === null ? null : size / usual
}

export const verdictOf = (ratio: number) => (ratio >= GREW ? 'more' : ratio <= SHRANK ? 'less' : 'same')

// A limit that changed is news until the person says they saw it, and is told
// again only after it has been back to the usual.
export function isUntold(list: readonly Spent[], window: Spent): boolean {
  const ratio = ratioOf(list, window)
  if (ratio === null) return false
  const verdict = verdictOf(ratio)
  if (verdict === 'same') return false
  for (const each of [window, ...before(list, window)]) {
    if (each.told === verdict) return false
    const last = each === window ? null : ratioOf(list, each)
    if (last !== null && verdictOf(last) === 'same') return true
  }
  return true
}

// Tokens gone from the window and left in it, going by what a percent has taken
// so far; null while too little has been seen.
export function tokensOf(window: Spent): { gone: number; left: number; fresh: number } | null {
  if (pointsOf(window) < ENOUGH_TO_SHOW || window.tokens === 0) return null
  const percent = window.tokens / pointsOf(window)
  return { gone: percent * window.to, left: percent * (100 - window.to), fresh: window.fresh / window.tokens }
}

async function change($: EngineInterface, how: (list: readonly Spent[]) => Spent[]): Promise<boolean> {
  try {
    for (let tries = 0; tries < 5; tries += 1) {
      const { value, version } = await $.store.get(STORED, { isVersioned: true })
      const list = how(Array.isArray(value) ? (value as Spent[]) : [])
      const { isSet } = await $.store.set(STORED, list, { ifVersion: version })
      if (!isSet) continue
      await update($, spent, () => list)
      return true
    }
  } catch {
    // the store is out of reach: the next save will do it
  }
  return false
}

const sum = (a: Unsaved, b: Unsaved): Unsaved => ({ usd: a.usd + b.usd, tokens: a.tokens + b.tokens, fresh: a.fresh + b.fresh })

// Where to count from: a chat opened again comes with all it cost before.
export async function startCost($: EngineInterface) {
  if ((await read($, costSeen)) !== null) return
  const usage = await $.session.usage()
  await update($, costSeen, () => usage.cost?.usd ?? null)
}

// The session's total as the engine has it.
export async function noteCost($: EngineInterface, usd: number) {
  const last = await read($, costSeen)
  await update($, costSeen, () => usd)
  if (last !== null && usd > last) await update($, unsaved, more => sum(more, { ...NOTHING, usd: usd - last }))
}

// Another conversation in the same window: its total has nothing to do with the last one's.
export async function forgetCost($: EngineInterface) {
  await update($, costSeen, () => null)
}

export async function noteTokens($: EngineInterface, usage: TurnUsage) {
  const fresh = usage.input_tokens + usage.cache_creation_input_tokens + usage.output_tokens
  await update($, unsaved, more => sum(more, { usd: 0, tokens: fresh + usage.cache_read_input_tokens, fresh }))
}

// Every session on this computer adds to one account of what was spent.
export async function saveSpent($: EngineInterface, own: readonly Limit[], t: number) {
  let more = NOTHING
  if (own.length > 0) {
    await update($, unsaved, waiting => {
      more = waiting
      return NOTHING
    })
  }
  if (more.usd > 0 || more.tokens > 0) {
    const isSaved = await change($, list => record(list, own, more, t))
    if (!isSaved) await update($, unsaved, waiting => sum(waiting, more))
    return
  }
  const kept = await $.store.get(STORED).catch(() => undefined)
  if (Array.isArray(kept)) await update($, spent, () => kept as Spent[])
}

export async function noteSeen($: EngineInterface, limits: readonly Limit[]) {
  await change($, list =>
    list.map(each => {
      if (each !== windowOf(list, limits, each.kind) || !isUntold(list, each)) return each
      return { ...each, told: verdictOf(ratioOf(list, each) ?? 1) as 'more' | 'less' }
    }),
  )
}
