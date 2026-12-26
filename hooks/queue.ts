import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Armed, Later, Limit, Work } from '../types'
import { formatIn, formatLeft } from './format'
import { nextReset, spentUntil } from './limits'
import { noteSent } from './night'
import { withPictures } from './pictures'
import { AFTER_RESET_MS, claim, MIN_MS, NO_WORK, PENDING, PRESSED, sessionKey } from './state'

const limits = atom({ plugin: 'limits-countdown', key: 'limits' } as const, [])
const limitsAt = atom({ plugin: 'limits-countdown', key: 'limitsAt' } as const, 0)
const queue = atom({ plugin: 'limits-countdown', key: 'queue' } as const, [])
const armed = atom({ plugin: 'limits-countdown', key: 'armed' } as const, null)
const isPicking = atom({ plugin: 'limits-countdown', key: 'isPicking' } as const, false)
const isTyping = atom({ plugin: 'limits-countdown', key: 'isTyping' } as const, false)
const isStopped = atom({ plugin: 'limits-countdown', key: 'isStopped' } as const, false)
const work = atom({ plugin: 'limits-countdown', key: 'work' } as const, NO_WORK)
const resume = atom({ plugin: 'limits-countdown', key: 'resume' } as const, null)

// A finished turn is left alone this long: a notification may start the next
// one, and a person at the keyboard has time to call the message off.
export const GRACE_MS = 10_000

// The order the band shows: what waits for the person's word, then for Claude
// to finish, then for its time, soonest first. Equals keep the order they came in.
const rankOf = (item: Later) => (item.isHeld ? 0 : item.isNext ? 1 : 2)
export const inOrder = (list: readonly Later[]) => [...list].sort((a, b) => rankOf(a) - rankOf(b) || a.dueAt - b.dueAt)

function itemOf(value: unknown, id: number): Later | null {
  if (typeof value !== 'object' || value === null) return null
  const { text, dueAt, isHeld, isReset, waitsFor, after, isNext, pictures, madeAt } = value as Later
  if (typeof text !== 'string' || typeof dueAt !== 'number') return null
  return {
    id,
    text,
    dueAt,
    ...(isHeld ? { isHeld: true } : {}),
    ...(isReset ? { isReset: true } : {}),
    ...(typeof waitsFor === 'number' ? { waitsFor } : {}),
    ...(typeof after === 'number' ? { after } : {}),
    ...(isNext ? { isNext: true } : {}),
    ...(Array.isArray(pictures) ? { pictures: pictures.filter(path => typeof path === 'string') } : {}),
    ...(typeof madeAt === 'number' ? { madeAt } : {}),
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
  return inOrder(list)
}

const nextId = (list: readonly Later[]) => list.reduce((max, item) => Math.max(max, item.id), 0) + 1

export async function edit($: EngineInterface, change: (list: readonly Later[]) => Later[]): Promise<Later[]> {
  const list = await update($, queue, list => inOrder(change(list)))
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

// The messages waiting in a conversation that /clear has just ended, for the
// one that takes its place.
export async function moveQueue($: EngineInterface, waiting: readonly Later[], from: string) {
  if (waiting.length === 0) return
  await edit($, () => [...waiting])
  await $.store.delete(from).catch(() => undefined)
}

export async function closePicker($: EngineInterface) {
  await update($, armed, () => null)
  await update($, isPicking, () => false)
  await update($, isTyping, () => false)
}

// The last message waiting for a reset: the next one waits for the reset after it.
function tailOf(list: readonly Later[]): Later | undefined {
  return list.filter(item => item.isReset && !item.isHeld).reduce<Later | undefined>((last, item) => (last === undefined || item.id > last.id ? item : last), undefined)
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

export const hasNext = (list: readonly Later[]) => list.some(item => item.isNext && !item.isHeld)

// Claude has something to finish: a turn under way, or work of its own that
// will bring it back.
export const isAtWork = ({ state, freeAt = 0 }: Work, t: number) => state === 'busy' || (state === 'stopped' && t < freeAt)

// The message a pick makes: its time, or its place in the chain of resets.
function itemFor(list: readonly Later[], text: string, choice: Armed, t: number, readings: readonly Limit[]): Omit<Later, 'id'> | null {
  if (choice.isNext) return { text, dueAt: PENDING, isNext: true }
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
export async function add($: EngineInterface, text: string, choice: Armed, pictures: string[] = []): Promise<{ item: Later; count: number } | null> {
  const t = await $.clock.now()
  const readings = await read($, limits)
  const made: { item?: Later } = {}
  const list = await edit($, list => {
    const shape = itemFor(list, text, choice, t, readings)
    if (shape === null) return [...list]
    made.item = { id: nextId(list), ...shape, ...(pictures.length > 0 ? { pictures } : {}), madeAt: t }
    return [...list, made.item]
  })
  await closePicker($)
  return made.item === undefined ? null : { item: made.item, count: list.length }
}

// When a message goes, as a person reads it: "через 2 ч" or "после 2-го сброса".
export function whenOf(list: readonly Later[], item: Later, t: number): string {
  if (item.isHeld) return 'не ушло вовремя'
  if (item.isNext) return list.find(each => each.isNext && !each.isHeld)?.id === item.id ? 'когда закончит' : 'следом'
  if (item.waitsFor !== undefined) return ordinalReset(cycleOf(list, item))
  if (item.after !== undefined) return 'после следующего сброса'
  return item.dueAt <= t ? 'отправляю' : formatIn(item.dueAt - t)
}

// The same in as few words as a column has room for.
export function whenShort(list: readonly Later[], item: Later, t: number, isBusy: boolean): string {
  if (item.isHeld) return 'не ушло'
  if (item.isNext) return whenOf(list, item, t)
  if (item.waitsFor !== undefined) return `${cycleOf(list, item)}-й сброс`
  if (item.after !== undefined) return 'после сброса'
  if (item.dueAt <= t) return isBusy ? 'когда закончит' : 'отправляю'
  return item.dueAt - t < MIN_MS ? '< 1 мин' : formatLeft(item.dueAt - t)
}

const totalOf = (count: number) => (count > 1 ? ` Всего: ${count}.` : '')

// What a pick answers with: when it goes, and how many wait.
export function addedText(list: readonly Later[], added: { item: Later; count: number }, t: number): string {
  const { item, count } = added
  const when = whenOf(list, item, t)
  const goes = when === 'когда закончит' ? 'уйдёт, когда закончит' : `${item.dueAt === PENDING ? 'уйдёт' : 'отправлю'} ${when}`
  return `Отложено: ${goes}.${totalOf(count)}`
}

function omit(item: Later, key: 'waitsFor' | 'after' | 'isNext'): Later {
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
      if (gone.isHeld) return { ...heir, after: gone.dueAt }
      if (gone.waitsFor !== undefined) return { ...heir, waitsFor: gone.waitsFor }
      if (gone.after !== undefined) return { ...heir, after: gone.after }
      return { ...heir, dueAt: gone.dueAt }
    })
}

// One put off before 0.12.2 has no name to claim it by.
async function claimed($: EngineInterface, { id, madeAt }: Later): Promise<boolean> {
  return madeAt === undefined || (await claim($, `${id}@${madeAt}`))
}

// Called off by the person, one or all: another window with the same chat open
// is not to send it either.
async function callOff($: EngineInterface, id?: number): Promise<Later[]> {
  let gone: Later[] = []
  await edit($, list => {
    gone = list.filter(each => id === undefined || each.id === id)
    return id === undefined ? [] : without(list, id)
  })
  for (const item of gone) await claimed($, item)
  return gone
}

// What was called off is not lost: it goes back to the prompt box, after what is
// being written there, a picture as the line that tells where it is kept.
// Resolves to whether the box took it.
export async function takeBack($: EngineInterface, id?: number): Promise<boolean> {
  const texts: string[] = []
  for (const { text, pictures } of await callOff($, id)) texts.push(await withPictures($, text, pictures))
  if (texts.length === 0) return false

  const text = texts.join('\n\n')
  try {
    const isEmpty = (await $.prompt.read()).text.trim() === ''
    const { isFilled } = await $.prompt.fill(isEmpty ? { text } : { text: `\n\n${text}`, mode: 'append' })
    if (isFilled) return true
  } catch {
    // no box to put it in
  }
  $.ui.log(`Отменённое сообщение, в поле ввода вернуть не получилось:\n${text}`)
  return false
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

async function isIdle($: EngineInterface): Promise<boolean> {
  try {
    const { state } = await $.session.info()
    return state === undefined || state.status === 'idle'
  } catch {
    return true
  }
}

// Nothing is under way and nothing waits its turn: a message meant for after
// that can go at once.
export async function isFree($: EngineInterface, t: number): Promise<boolean> {
  if (isAtWork(await read($, work), t) || (await read($, resume)) !== null) return false
  return !hasNext(await read($, queue))
}

// Claude is done: the first message waiting for that is due now, and the one
// behind it waits for the turn this one starts. A continuation goes first.
export async function nextDue($: EngineInterface, t: number) {
  const list = await read($, queue)
  const item = list.find(each => each.isNext && !each.isHeld)
  if (item === undefined || list.some(each => !each.isHeld && each.dueAt <= t)) return
  const last = await read($, work)
  if (last.state !== 'stopped' || isAtWork(last, t) || t < last.at + GRACE_MS) return
  if ((await read($, resume)) !== null || !(await isIdle($))) return
  const taken: Work = { state: 'fresh', at: t }
  await update($, work, () => taken)
  await edit($, list => list.map(each => (each.id === item.id ? { ...omit(each, 'isNext'), dueAt: t } : each)))
}

// A message that could not go waits for the person's word.
const heldOf = (item: Later): Later => ({ ...omit(omit(omit(item, 'waitsFor'), 'after'), 'isNext'), isHeld: true })

// Its time went by unsent: whoever waits behind it waits for the reset after that.
export const hold = (list: readonly Later[], id: number): Later[] =>
  list.map(each => {
    if (each.id === id) return heldOf(each)
    if (each.waitsFor !== id) return each
    return { ...omit(each, 'waitsFor'), after: list.find(gone => gone.id === id)?.dueAt ?? 0 }
  })

// How many are on their way: the clock starts none beside another, a press may.
let sendings = 0

// Sends the soonest message whose time has come, one a call, so that each
// is a turn of its own; `id` sends that one now, whatever its time.
export async function sendDue($: EngineInterface, id?: number) {
  // While Claude works it stays on the list, where it outlives a restart, can be
  // called off, and waits for the reset if the limit runs out first.
  if (id === undefined && (sendings > 0 || !(await isIdle($)))) return
  const list = await read($, queue)
  const t = await $.clock.now()
  let item: Later | undefined

  if (id === undefined) {
    item = list.find(each => !each.isHeld && each.dueAt <= t)
    if (item === undefined) return
    if (await read($, isStopped)) {
      const refused = item.id
      await edit($, list => hold(list, refused))
      return
    }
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

  // Whoever takes it off the list sends it, so that it never goes twice.
  const sending = item
  let isMine = false
  sendings += 1
  try {
    await edit($, list => {
      isMine = list.some(each => each.id === sending.id)
      return afterSent(list, sending.id, t)
    })
    if (!isMine) return
    if (!(await claimed($, sending))) {
      if (id !== undefined) $.ui.toast('Уже отправлено или отменено')
      return
    }
    const sent = await $.prompt.submit({ text: await withPictures($, sending.text, sending.pictures), asUser: true, ...(id === undefined ? {} : { consent: PRESSED }) })
    if (sent.drop !== undefined) throw new Error(sent.drop)
    if (id === undefined) await noteSent($)
    else await update($, isStopped, () => false)
  } catch (err) {
    // Under a new name: the old one is spent.
    await edit($, list => [...list, { ...heldOf(sending), madeAt: t }])
    $.ui.toast(`Не отправилось: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    sendings -= 1
  }
}
