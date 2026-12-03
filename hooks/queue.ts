import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Armed, Later, Limit } from '../types'
import { formatLeft } from './format'
import { nextReset, spentUntil } from './limits'
import { AFTER_RESET_MS, PENDING, sessionKey } from './state'

const limits = atom({ plugin: 'limits-countdown', key: 'limits' } as const, [])
const limitsAt = atom({ plugin: 'limits-countdown', key: 'limitsAt' } as const, 0)
const queue = atom({ plugin: 'limits-countdown', key: 'queue' } as const, [])
const armed = atom({ plugin: 'limits-countdown', key: 'armed' } as const, null)
const isPicking = atom({ plugin: 'limits-countdown', key: 'isPicking' } as const, false)
const isTyping = atom({ plugin: 'limits-countdown', key: 'isTyping' } as const, false)

// Soonest first; messages due at the same moment keep the order they came in.
export const soonestFirst = (list: readonly Later[]) => [...list].sort((a, b) => a.dueAt - b.dueAt)

function itemOf(value: unknown, id: number): Later | null {
  if (typeof value !== 'object' || value === null) return null
  const { text, dueAt, isHeld, isReset, waitsFor, after } = value as Later
  if (typeof text !== 'string' || typeof dueAt !== 'number') return null
  return {
    id,
    text,
    dueAt,
    ...(isHeld ? { isHeld: true } : {}),
    ...(isReset ? { isReset: true } : {}),
    ...(typeof waitsFor === 'number' ? { waitsFor } : {}),
    ...(typeof after === 'number' ? { after } : {}),
  }
}

const idOf = (value: unknown) =>
  typeof value === 'object' && value !== null && typeof (value as Later).id === 'number' ? (value as Later).id : null

// What the store holds: a list since 0.9.0, the one message 0.8 kept before.
// Ids are kept, since a chain of resets refers to them.
export function queueOf(value: unknown): Later[] {
  const kept: unknown[] = Array.isArray(value) ? value : [value]
  let next = kept.reduce<number>((max, each) => Math.max(max, idOf(each) ?? 0), 0) + 1
  const list: Later[] = []
  for (const each of kept) {
    const item = itemOf(each, idOf(each) ?? next++)
    if (item !== null) list.push(item)
  }
  return soonestFirst(list)
}

const nextId = (list: readonly Later[]) => list.reduce((max, item) => Math.max(max, item.id), 0) + 1

export async function edit($: EngineInterface, change: (list: readonly Later[]) => Later[]): Promise<Later[]> {
  const list = await update($, queue, list => soonestFirst(change(list)))
  // The copy on disk only serves a restart: without it the messages still
  // go out while this session runs.
  try {
    const key = await sessionKey($, 'later')
    if (list.length === 0) await $.store.delete(key)
    else await $.store.set(key, list)
  } catch {
    // kept for this run only
  }
  return list
}

export async function closePicker($: EngineInterface) {
  await update($, armed, () => null)
  await update($, isPicking, () => false)
  await update($, isTyping, () => false)
}

// The last message waiting for a reset: the next one waits for the reset after it.
function tailOf(list: readonly Later[]): Later | undefined {
  return list.filter(item => item.isReset).reduce<Later | undefined>((last, item) => (last === undefined || item.id > last.id ? item : last), undefined)
}

// Which reset a message waits for, counted from now: 1 for the next one.
export function cycleOf(list: readonly Later[], item: Later): number {
  let cycle = 1
  let at: Later | undefined = item
  const seen = new Set<number>()
  while (at?.waitsFor !== undefined && !seen.has(at.id)) {
    seen.add(at.id)
    const before: number = at.waitsFor
    at = list.find(each => each.id === before)
    if (at === undefined) break
    cycle += 1
  }
  return cycle
}

// The reset the next "after the reset" pick waits for: 1, 2, 3...
export function nextCycle(list: readonly Later[]): number {
  const tail = tailOf(list)
  return tail === undefined ? 1 : cycleOf(list, tail) + 1
}

export const ordinalReset = (cycle: number) => (cycle <= 1 ? 'после сброса' : `после ${cycle}-го сброса`)

// The message a pick makes: its time, or its place in the chain of resets.
function itemFor(list: readonly Later[], text: string, choice: Armed, t: number, readings: readonly Limit[]): Omit<Later, 'id'> | null {
  if (choice.isReset) {
    const tail = tailOf(list)
    if (tail !== undefined) return { text, dueAt: PENDING, isReset: true, waitsFor: tail.id }
    const reset = nextReset(readings, t)
    return reset === null ? null : { text, dueAt: reset.at + AFTER_RESET_MS, isReset: true }
  }
  return { text, dueAt: choice.at ?? t + (choice.ms ?? 0) }
}

// One more message waits; resolves to it and how many wait now, or null when
// its reset is not known.
export async function add($: EngineInterface, text: string, choice: Armed): Promise<{ item: Later; count: number } | null> {
  const t = await $.clock.now()
  const readings = await read($, limits)
  const made: { item?: Later } = {}
  const list = await edit($, list => {
    const shape = itemFor(list, text, choice, t, readings)
    if (shape === null) return [...list]
    made.item = { id: nextId(list), ...shape }
    return [...list, made.item]
  })
  await closePicker($)
  return made.item === undefined ? null : { item: made.item, count: list.length }
}

// When a message goes, as a person reads it: "через 2 ч" or "после 2-го сброса".
export function whenOf(list: readonly Later[], item: Later, t: number): string {
  if (item.isHeld) return 'не отправлено вовремя'
  if (item.waitsFor !== undefined) return ordinalReset(cycleOf(list, item))
  if (item.after !== undefined) return 'после следующего сброса'
  return item.dueAt <= t ? 'отправляю' : `через ${formatLeft(item.dueAt - t)}`
}

const totalOf = (count: number) => (count > 1 ? ` Всего отложено: ${count}.` : '')

// What a pick answers with: when it goes, and how many wait.
export function addedText(list: readonly Later[], added: { item: Later; count: number }, t: number): string {
  const { item, count } = added
  const when = item.dueAt === PENDING ? `уйдёт ${whenOf(list, item, t)}` : `отправлю через ${formatLeft(item.dueAt - t)}`
  return `Отложено: ${when}.${totalOf(count)}`
}

function omit(item: Later, key: 'waitsFor' | 'after'): Later {
  const copy = { ...item }
  delete copy[key]
  return copy
}

// A message leaves the queue unsent: the one waiting for it takes its place.
export function without(list: readonly Later[], id: number): Later[] {
  const gone = list.find(each => each.id === id)
  if (gone === undefined) return [...list]
  return list
    .filter(each => each.id !== id)
    .map(each => {
      if (each.waitsFor !== id) return each
      const heir = omit(each, 'waitsFor')
      if (gone.waitsFor !== undefined) return { ...heir, waitsFor: gone.waitsFor }
      if (gone.after !== undefined) return { ...heir, after: gone.after }
      return { ...heir, dueAt: gone.dueAt }
    })
}

// A message went at `t`: the one waiting for it now waits for the reset after `t`.
function afterSent(list: readonly Later[], id: number, t: number): Later[] {
  return list.filter(each => each.id !== id).map(each => (each.waitsFor === id ? { ...omit(each, 'waitsFor'), after: t } : each))
}

// A reading taken after a message of the chain went tells the reset the next
// one waits for.
export async function resolveChain($: EngineInterface, t: number) {
  if (!(await read($, queue)).some(item => item.after !== undefined)) return
  const takenAt = await read($, limitsAt)
  const list$ = await read($, limits)
  await edit($, list =>
    list.map(item => {
      if (item.after === undefined || takenAt <= item.after) return item
      const reset = nextReset(list$, t)
      if (reset === null || reset.at <= item.after) return item
      return { ...omit(item, 'after'), dueAt: reset.at + AFTER_RESET_MS }
    }),
  )
}

let isSending = false

// Sends the soonest message whose time has come, one a call, so that each
// is a turn of its own; `id` sends that one now, whatever its time.
export async function sendDue($: EngineInterface, id?: number) {
  if (isSending) return
  const list = await read($, queue)
  const t = await $.clock.now()
  let item: Later | undefined

  if (id === undefined) {
    item = list.find(each => !each.isHeld && each.dueAt <= t)
    if (item === undefined) return
    const spent = spentUntil(await read($, limits), t)
    if (spent !== null) {
      // Every message that would fall before the reset waits for it, in order.
      const after = spent.at + AFTER_RESET_MS
      await edit($, list => list.map(each => (!each.isHeld && each.dueAt < after ? { ...each, dueAt: after } : each)))
      return
    }
  } else {
    item = list.find(each => each.id === id)
  }
  if (item === undefined) return

  const sending = item
  isSending = true
  try {
    await edit($, list => afterSent(list, sending.id, t))
    const sent = await $.prompt.submit({ text: sending.text, asUser: true })
    if (sent.drop !== undefined) throw new Error(sent.drop)
  } catch (err) {
    await edit($, list => [...list, { ...omit(omit(sending, 'waitsFor'), 'after'), isHeld: true }])
    $.ui.toast(`Отложенное сообщение не ушло: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    isSending = false
  }
}
