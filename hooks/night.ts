import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Away, ModeSettings, Night, Resume, Work } from '../types'
import { isLastStep, isNews, nearLimits, nextReset, overCap, plain, spentUntil, warnedOf } from './limits'
import { DAY_NOTE, NIGHT_NOTE, NO_MORE_ALONE, NUDGE, nearNote, questionsNote, tell } from './notes'
import { mergeQuestions, questionsOf } from './questions'
import { AFTER_RESET_MS, claim, LATE_MS, MIN_MS, NO_SETTINGS, NO_STREAK, NO_WORK, PENDING, PRESSED, SETTLING_MS, sessionKey } from './state'

const limits = atom({ plugin: 'limits-countdown', key: 'limits' } as const, [])
const queue = atom({ plugin: 'limits-countdown', key: 'queue' } as const, [])
const settings = atom({ plugin: 'limits-countdown', key: 'settings' } as const, NO_SETTINGS)
const away = atom({ plugin: 'limits-countdown', key: 'away' } as const, null)
const work = atom({ plugin: 'limits-countdown', key: 'work' } as const, NO_WORK)
const warned = atom({ plugin: 'limits-countdown', key: 'warned' } as const, {})
const isStopped = atom({ plugin: 'limits-countdown', key: 'isStopped' } as const, false)
const resume = atom({ plugin: 'limits-countdown', key: 'resume' } as const, null)
const night = atom({ plugin: 'limits-countdown', key: 'night' } as const, null)
const stepAt = atom({ plugin: 'limits-countdown', key: 'stepAt' } as const, 0)
const leftOn = atom({ plugin: 'limits-countdown', key: 'leftOn' } as const, [] as string[])
const streak = atom({ plugin: 'limits-countdown', key: 'streak' } as const, NO_STREAK)
const knowsNight = atom({ plugin: 'limits-countdown', key: 'knowsNight' } as const, false)

// A failure this soon after a continuation counts as the continuation failing:
// each one in a row makes the next pause longer, and an outage costs nothing.
const QUICK_MS = 3 * MIN_MS
const PAUSES_MS = [5, 15, 30, 60].map(minutes => minutes * MIN_MS)
const pauseAfter = (fails: number) => PAUSES_MS[Math.min(fails, PAUSES_MS.length - 1)] ?? 0
// A limit hit with no reset time known: try again after this.
const UNKNOWN_RESET_MS = 30 * MIN_MS
// Stops in a row with no tool call in between before the agent is let be.
const MAX_IDLE_STOPS = 2
const MAX_NUDGES = 50
const LET_BE_MS = 5_000
const MAX_RESUMES = 50
// A message of the queue due this close to a continuation carries the work on.
const QUEUE_SLACK_MS = 5 * MIN_MS
// A shell still running this long after Claude stopped is a server left on,
// not work it waits for: of 84 shells started in three weeks none that ended
// took an hour.
const LEFT_RUNNING_MS = 60 * MIN_MS
const RETRYABLE = new Set(['overloaded', 'server_error', 'unknown', 'max_output_tokens'])
export const CAPS: readonly (number | null)[] = [null, 80, 90, 95]
// The word on a line of its own, or a last sentence of one word: «пока не пишу
// ГОТОВО» is not it.
const DONE = /(?:^|\n|[.!?…]\s)[^\p{L}\p{N}\n]*(?:ГОТОВО|DONE)[^\p{L}\p{N}]*$/u
// The same of the pause that Claude is asked for as a window runs out.
const PAUSED = /(?:^|\n|[.!?…]\s)[^\p{L}\p{N}\n]*ПАУЗА[^\p{L}\p{N}]*$/u
// The API's own word that a 429 is a passing one, with the limits not at fault.
const NOT_THE_LIMIT = /not your usage limit/i

const RESUME_TEXT: Record<Resume['why'], string> = {
  limit: 'Лимит сбросился. Продолжай с того места, где остановился.',
  error: 'Была ошибка API. Продолжай с того места, где остановился.',
  quiet: 'Фоновая работа идёт уже час. Проверь её: если ждать больше нечего, продолжай задачу.',
}

const FRESH_NIGHT = (since: number): Night => ({ since, resumes: 0, nudges: 0, sent: 0, refusals: 0, questions: [] })

const numberOf = (value: unknown) => (typeof value === 'number' ? value : 0)

// Up to 0.18 the continuation was off until switched on, so an "off" of theirs
// is nobody's choice: `isChosen` tells the ones that are.
function settingsOf(value: unknown, isChosen: boolean): ModeSettings | null {
  if (typeof value !== 'object' || value === null) return null
  const { autoContinue, weekCap } = value as ModeSettings
  return { autoContinue: autoContinue !== false || !isChosen, weekCap: typeof weekCap === 'number' ? weekCap : null }
}

const isDefault = (s: ModeSettings) => s.autoContinue === NO_SETTINGS.autoContinue && s.weekCap === NO_SETTINGS.weekCap

function awayOf(value: unknown): Away | null {
  if (typeof value !== 'object' || value === null) return null
  const { since } = value as Away
  return typeof since === 'number' ? { since } : null
}

function resumeOf(value: unknown): Resume | null {
  if (typeof value !== 'object' || value === null) return null
  const { at, why, madeAt } = value as Resume
  if (typeof at !== 'number' || (why !== 'limit' && why !== 'error' && why !== 'quiet')) return null
  return { at, why, ...(typeof madeAt === 'number' ? { madeAt } : {}) }
}

function nightOf(value: unknown): Night | null {
  if (typeof value !== 'object' || value === null) return null
  const { since, resumes, nudges, sent, refusals, questions, isDone, isSeen, stop } = value as Night
  if (typeof since !== 'number') return null
  return {
    since,
    resumes: numberOf(resumes),
    nudges: numberOf(nudges),
    sent: numberOf(sent),
    refusals: numberOf(refusals),
    questions: Array.isArray(questions) ? questions.filter((q): q is string => typeof q === 'string') : [],
    ...(isDone === true ? { isDone: true } : {}),
    ...(isSeen === true ? { isSeen: true } : {}),
    ...(typeof stop === 'string' ? { stop } : {}),
  }
}

// The switches, «Я спать», a waiting continuation and the night's log outlive
// a restart of the app, as the queue does.
async function saveMode($: EngineInterface) {
  const kept = {
    settings: await read($, settings),
    away: await read($, away),
    resume: await read($, resume),
    night: await read($, night),
    knowsNight: await read($, knowsNight),
  }
  const isPlain = isDefault(kept.settings) && !kept.away && !kept.resume && !kept.night && !kept.knowsNight
  try {
    const key = await sessionKey($, 'mode')
    if (isPlain) await $.store.delete(key)
    else await $.store.set(key, { ...kept, isChosen: true, at: await $.clock.now() })
  } catch {
    // kept for this run only
  }
}

export async function restoreMode($: EngineInterface, t: number) {
  try {
    const kept = await $.store.get(await sessionKey($, 'mode'))
    if (typeof kept !== 'object' || kept === null) return
    const { settings: s, away: a, resume: r, night: n } = kept as Record<string, unknown>
    const switches = settingsOf(s, (kept as { isChosen?: unknown }).isChosen === true)
    if (switches !== null) await update($, settings, () => switches)
    const sleeping = awayOf(a)
    if (sleeping !== null) await update($, away, () => sleeping)
    // Up to 0.14 Claude was told at the press itself.
    const knew = (kept as { knowsNight?: unknown }).knowsNight ?? sleeping !== null
    await update($, knowsNight, () => knew === true)
    const log = nightOf(n)
    if (log !== null) await update($, night, () => log)
    const waiting = resumeOf(r)
    if (waiting !== null && waiting.at >= t - LATE_MS) await update($, resume, () => waiting)
    else if (waiting !== null) {
      await update($, night, n => ({ ...(n ?? FRESH_NIGHT(t)), stop: 'Не продолжил: приложение было закрыто' }))
      await saveMode($)
    }
    if ((s as { autonomous?: unknown } | null | undefined)?.autonomous === true) {
      await tell($, NO_MORE_ALONE)
      await saveMode($)
    }
  } catch {
    // the switches start as they come
  }
}

const KEPT_MS = 30 * 24 * 60 * MIN_MS

// What chats left long ago kept, their questions among it, does not stay on disk.
export async function forgetOld($: EngineInterface, t: number) {
  try {
    for (const key of await $.store.keys()) {
      if (!key.startsWith('mode:')) continue
      const kept = (await $.store.get(key)) as { at?: unknown } | null | undefined
      if (typeof kept?.at === 'number' && t - kept.at > KEPT_MS) await $.store.delete(key)
    }
  } catch {
    // another start will do it
  }
}

// The switches and «Я спать» in the conversation that /clear has just begun,
// which knows nothing of the night yet. The one it ended is asleep no more.
export async function moveMode($: EngineInterface, switches: ModeSettings, sleeping: Away | null, from: string) {
  await $.store.delete(from).catch(() => undefined)
  if (sleeping === null && isDefault(switches)) return
  await update($, settings, () => switches)
  await update($, away, () => sleeping)
  await update($, knowsNight, () => false)
  await saveMode($)
}

export async function setSettings($: EngineInterface, change: (s: ModeSettings) => ModeSettings) {
  const before = await read($, settings)
  const after = await update($, settings, change)
  await saveMode($)
  if (after.autoContinue && !before.autoContinue) await pickUp($)
  if (!after.autoContinue && before.autoContinue && !(await goesOn($))) await cancelResume($)
}

async function log($: EngineInterface, change: (n: Night) => Night) {
  const t = await $.clock.now()
  await update($, night, n => change(n ?? FRESH_NIGHT(t)))
  await saveMode($)
}

export async function clearNight($: EngineInterface) {
  await update($, night, () => null)
  await saveMode($)
}

export async function cancelResume($: EngineInterface) {
  await update($, resume, () => null)
  await saveMode($)
}

async function halt($: EngineInterface, why: string) {
  await update($, resume, () => null)
  await log($, n => ({ ...n, stop: why }))
}

const capText = (week: number, cap: number) => `Стоп: неделя ${week}%, потолок ${cap}%`

// The work goes on by itself past a limit: the switch says so, the person
// sleeps, or a message waits for Claude to finish what it could not.
async function goesOn($: EngineInterface): Promise<boolean> {
  if ((await read($, settings)).autoContinue || (await read($, away)) !== null) return true
  return (await read($, queue)).some(item => item.isNext && !item.isHeld)
}

// Someone pressed Stop: they are here, and nothing is done in their place, not
// even a word to Claude, until they write.
export async function isAlone($: EngineInterface): Promise<boolean> {
  return (await read($, away)) !== null && !(await read($, isStopped))
}

// A new night's log: the questions nobody has looked at yet stay in it.
const nextNight = (last: Night | null, t: number): Night | null =>
  last === null || last.isSeen || last.questions.length === 0 ? null : { ...FRESH_NIGHT(t), questions: last.questions }

// «Я спать»: from now on Claude works alone. A night starts with a clean log,
// and picks up a turn that a limit had cut before the button was pressed.
export async function fallAsleep($: EngineInterface) {
  const t = await $.clock.now()
  await update($, away, () => ({ since: t }))
  await update($, streak, () => NO_STREAK)
  await update($, night, last => nextNight(last, t))
  await saveMode($)
  await tellSoon($)
  await pickUp($)
}

export async function wakeUp($: EngineInterface) {
  const sleeping = await read($, away)
  if (sleeping === null) return
  await update($, away, () => null)
  await update($, streak, () => NO_STREAK)
  await saveMode($)
  // What the press had picked up goes with it; a turn cut in the night itself is still gone on with.
  if ((await read($, work)).at < sleeping.since && !(await goesOn($))) await cancelResume($)
  await tellSoon($)
  $.ui.toast('Ночной режим выключен')
}

// Claude hears of the night only when it is about to read something, and then
// only of what changed since the last time: the button pressed back and forth
// costs nothing. What is told as a tool starts or runs comes with its result.
export async function tellMode($: EngineInterface) {
  const isNight = (await read($, away)) !== null
  let isNews = false
  await update($, knowsNight, knew => {
    isNews = knew !== isNight
    return isNight
  })
  if (!isNews) return
  await saveMode($)
  await tell($, isNight ? NIGHT_NOTE : DAY_NOTE)
}

// A press while Claude works is told once the person has let the button be.
let presses = 0
async function tellSoon($: EngineInterface) {
  presses += 1
  const mine = presses
  $.clock.after(LET_BE_MS, async () => {
    if (mine === presses && (await read($, work)).state === 'busy') await tellMode($)
  })
}

const isSettling = (sleeping: Away, t: number) => t - sleeping.since < SETTLING_MS

// Nothing goes on by itself in the place of a person who is here.
export async function personStopped($: EngineInterface) {
  if ((await read($, resume)) !== null) await cancelResume($)
  await update($, streak, () => NO_STREAK)
}

// A sign of them later than the evening ends the night.
export async function personIsBack($: EngineInterface, at?: number) {
  const sleeping = await read($, away)
  if (sleeping !== null && !isSettling(sleeping, at ?? (await $.clock.now()))) await wakeUp($)
}

// The person's own message. In the first hour after «Я спать» it still sets
// up the night, which then counts from it; later it ends the night. The
// morning's summary stays for this message and goes with the next one. One sent
// while Claude works is handed over only when its step ends, and was written at
// some time since that step began.
export async function personSpoke($: EngineInterface, isMidTurn: boolean) {
  await personStopped($)
  const t = await $.clock.now()
  const writtenAt = (isMidTurn && (await read($, stepAt))) || t
  const sleeping = await read($, away)
  const summary = await read($, night)
  const isUnread = summary !== null && !summary.isSeen
  if (isUnread && summary.questions.length > 0) await tell($, questionsNote(summary.questions))
  if (sleeping !== null && isSettling(sleeping, writtenAt)) {
    await update($, night, last => nextNight(last, t))
    await saveMode($)
  } else {
    if (isUnread) await log($, n => ({ ...n, isSeen: true }))
    else if (summary !== null) await clearNight($)
    await personIsBack($, writtenAt)
  }
  await tellMode($)
  await tellNear($, t)
}

// A turn of the main conversation began: how the last one ended is no news,
// and a continuation still waiting has been overtaken, by the app's own say.
// Should this turn hit the limit too, it is waited out anew.
export async function turnBegan($: EngineInterface) {
  const running: Work = { state: 'busy', at: await $.clock.now() }
  const last = await read($, work)
  // What outlived the wait is a server left on, and is waited for no more.
  if (last.shells !== undefined && last.freeAt !== undefined && running.at >= last.freeAt) {
    const shells = last.shells
    await update($, leftOn, () => shells)
  }
  await update($, work, () => running)
  if ((await read($, resume)) !== null) await cancelResume($)
  const summary = await read($, night)
  if (summary === null || (!summary.isDone && summary.stop === undefined)) return
  // The person's own turn in the morning: the night they answer about ended as it did.
  await log($, ({ isDone, stop: _, ...rest }) => (isDone && rest.isSeen ? { ...rest, isDone } : rest))
}

// A turn that ended in no other way the mod hears of: stopped by hand.
export async function turnEnded($: EngineInterface) {
  const cut: Work = { state: 'fresh', at: await $.clock.now() }
  await update($, work, last => (last.state === 'busy' ? cut : last))
}

// Claude is told when a limit has come a step nearer than it knows: once a
// step, or it would repeat the warning to the person in every reply. Not before
// the first reply: till then the numbers may be another account's.
async function tellNear($: EngineInterface, t: number) {
  if ((await $.session.usage()).rateLimits.length === 0) return
  const near = nearLimits(await read($, limits), t)
  if (!isNews(near, await read($, warned))) return
  await update($, warned, () => warnedOf(near))
  const isCapped = overCap(await read($, limits), (await read($, settings)).weekCap, t) !== null
  const isQueued = (await read($, queue)).some(item => item.isReset && !item.isHeld)
  await tell($, nearNote(near, t, { goesOn: isQueued || (!isCapped && (await goesOn($))), isHere: (await read($, away)) === null }))
}

// A reading came: with no turn under way it waits for the person's message.
export async function warnNear($: EngineInterface) {
  if ((await read($, work)).state === 'busy') await tellNear($, await $.clock.now())
}

// The conversation was summed up, and what Claude was told went with it.
export async function wasCompacted($: EngineInterface) {
  await update($, warned, () => ({}))
  await update($, knowsNight, () => false)
  await saveMode($)
}

export async function countTool($: EngineInterface, isMain: boolean) {
  if ((await read($, away)) === null) return
  const t = await $.clock.now()
  if (isMain) await update($, stepAt, () => t)
  await update($, streak, run => ({ ...run, tools: run.tools + 1 }))
}

// The turn died on an API error.
export async function turnFailed($: EngineInterface, { error, message = '' }: { error: string; message?: string }) {
  const cause = error === 'rate_limit' && NOT_THE_LIMIT.test(message) ? 'overloaded' : error
  const failed: Work = { state: 'failed', at: await $.clock.now(), error: cause }
  await update($, work, () => failed)
  if (!(await read($, isStopped))) await waitAndGoOn($, cause, failed.at)
}

// Switched on after the turn had already died: no failure will come to say so.
async function pickUp($: EngineInterface) {
  const last = await read($, work)
  if (last.state === 'failed' && last.error !== undefined && (await read($, resume)) === null) {
    await waitAndGoOn($, last.error, last.at)
  }
}

// Waits for the reset (a limit) or a short pause (a passing error) and goes
// on then, where the work goes on by itself at all.
async function waitAndGoOn($: EngineInterface, error: string, failedAt: number) {
  if (!(await goesOn($))) return
  const t = await $.clock.now()
  // One continuation fails once, whatever else falls after it.
  const { fails } = await update($, streak, run =>
    run.resumedAt === 0 ? run : { ...run, resumedAt: 0, fails: t - run.resumedAt < QUICK_MS ? run.fails + 1 : 0 },
  )

  if (error === 'rate_limit') {
    const isLongOver = t - failedAt > UNKNOWN_RESET_MS
    return waitForReset($, t, isLongOver ? t : t + Math.max(UNKNOWN_RESET_MS, pauseAfter(fails)))
  }
  if (RETRYABLE.has(error)) return goOnAt($, t + pauseAfter(fails), 'error')
  return halt($, `Стоп: ошибка ${error}`)
}

async function goOnAt($: EngineInterface, at: number, why: Resume['why']) {
  const madeAt = await $.clock.now()
  await update($, resume, () => ({ at, why, madeAt }))
  await saveMode($)
}

// Goes on after the reset that lifts the limit, or at `otherwise` with none known.
async function waitForReset($: EngineInterface, t: number, otherwise: number) {
  let list = await read($, limits)
  try {
    const fresh = plain((await $.session.usage()).rateLimits)
    if (fresh.length > 0) list = fresh
  } catch {
    // the last reading stands
  }
  const reset = nextReset(list, t)
  const at = reset === null ? otherwise : reset.at + AFTER_RESET_MS
  const { weekCap } = await read($, settings)
  const week = overCap(list, weekCap, at)
  if (week !== null && weekCap !== null) return halt($, capText(week, weekCap))
  return goOnAt($, at, 'limit')
}

// The continuation's time has come, or `isForced` sends it now.
export async function resumeDue($: EngineInterface, isForced = false) {
  const waiting = await read($, resume)
  if (waiting === null) return
  const t = await $.clock.now()
  if (!isForced && waiting.at > t) return

  if (!isForced && (await read($, queue)).some(item => !item.isHeld && item.dueAt <= t + QUEUE_SLACK_MS)) {
    return cancelResume($)
  }
  const { weekCap } = await read($, settings)
  const week = overCap(await read($, limits), weekCap, t)
  if (!isForced && week !== null && weekCap !== null) return halt($, capText(week, weekCap))
  if (!isForced && ((await read($, night))?.resumes ?? 0) >= MAX_RESUMES) {
    return halt($, `Стоп: продолжал уже ${MAX_RESUMES} раз`)
  }

  // Whoever clears it sends it, so that it never goes twice.
  let isMine = false
  await update($, resume, last => {
    isMine = last !== null
    return null
  })
  if (!isMine) return
  // Another window with the same chat open has gone on already.
  if (waiting.madeAt !== undefined && !(await claim($, `${await sessionKey($, 'resume')}@${waiting.madeAt}`))) return
  await update($, streak, run => ({ ...run, resumedAt: t, tools: 0, idle: 0 }))
  await log($, ({ isDone: _, ...n }) => ({ ...n, resumes: n.resumes + 1 }))
  try {
    const sent = await $.prompt.submit({ text: RESUME_TEXT[waiting.why], asUser: true, ...(isForced ? { consent: PRESSED } : {}) })
    if (sent.drop !== undefined) throw new Error(sent.drop)
    if (isForced) await update($, isStopped, () => false)
  } catch (err) {
    await log($, n => ({ ...n, resumes: n.resumes - 1 }))
    await halt($, `Не продолжил: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// What the night did in the person's place, for the morning.
export async function noteQuestion($: EngineInterface, asked: readonly string[]) {
  await log($, n => ({ ...n, questions: mergeQuestions(n.questions, asked) }))
}

export async function noteRefusal($: EngineInterface) {
  await log($, n => ({ ...n, refusals: n.refusals + 1 }))
}

export async function noteSent($: EngineInterface) {
  if ((await read($, away)) !== null) await log($, n => ({ ...n, sent: n.sent + 1 }))
}

type Stopped = {
  last_assistant_message?: string
  background_tasks?: readonly { id: string; type: string }[]
  session_crons?: readonly { recurring: boolean }[]
}

const replyOf = (e: Stopped) => (e.last_assistant_message ?? '').trim()

// What still runs that Claude may be waiting for: a server left on is not.
async function tasksOf($: EngineInterface, e: Stopped) {
  const known = await read($, leftOn)
  return (e.background_tasks ?? []).filter(task => !known.includes(task.id))
}

// Claude put the work off till the reset, as it was asked to near the end of a
// window: one that was still running as this turn began, and not an old one.
async function isPaused($: EngineInterface, e: Stopped): Promise<boolean> {
  if (!PAUSED.test(replyOf(e)) || (await read($, isStopped)) || !(await goesOn($))) return false
  const told = (await read($, warned)).five_hour
  return told !== undefined && isLastStep({ ...told, kind: 'five_hour' }) && told.resetsAt > (await read($, work)).at
}

// The agent stopped of itself. While the person sleeps it is sent on with a
// word that it is alone, unless it wrote ГОТОВО, waits for work of its own, or
// stopped twice in a row without doing anything.
export async function nudgeOf($: EngineInterface, e: Stopped): Promise<string | null> {
  if (!(await isAlone($))) return null
  const asked = questionsOf(replyOf(e))
  if (asked.length > 0) await log($, n => ({ ...n, questions: mergeQuestions(asked, n.questions) }))
  if (DONE.test(replyOf(e))) {
    await log($, n => ({ ...n, isDone: true }))
    return null
  }
  if (await isPaused($, e)) return null
  if ((await tasksOf($, e)).length > 0 || (e.session_crons?.length ?? 0) > 0) return null

  const t = await $.clock.now()
  const list = await read($, limits)
  // A spent limit is waited out, not pushed against.
  if (spentUntil(list, t) !== null) {
    await waitForReset($, t, t + UNKNOWN_RESET_MS)
    return null
  }
  const { weekCap } = await read($, settings)
  const week = overCap(list, weekCap, t)
  if (week !== null && weekCap !== null) {
    await halt($, capText(week, weekCap))
    return null
  }
  if (((await read($, night))?.nudges ?? 0) >= MAX_NUDGES) {
    await halt($, `Стоп: подтолкнул уже ${MAX_NUDGES} раз`)
    return null
  }

  const run = await read($, streak)
  const idle = run.tools === 0 ? run.idle + 1 : 0
  if (idle >= MAX_IDLE_STOPS) {
    await update($, streak, r => ({ ...r, tools: 0, idle: 0 }))
    await halt($, 'Claude остановился, ждёт тебя')
    return null
  }
  await update($, streak, r => ({ ...r, tools: 0, idle }))
  await log($, n => ({ ...n, nudges: n.nudges + 1 }))
  await tellMode($)
  return NUDGE
}

// The turn is over. Claude is done at once if nothing of its own is still
// running, or if it said so itself; a wakeup or a helper will bring it back,
// and so will a shell, unless that is a server left on.
export async function turnStopped($: EngineInterface, e: Stopped) {
  const t = await $.clock.now()
  const isPause = await isPaused($, e)
  const resetsAt = (await read($, warned)).five_hour?.resetsAt ?? 0
  const tasks = await tasksOf($, e)
  const isDone = (await read($, away)) !== null && DONE.test(replyOf(e))
  const comesBack =
    (e.session_crons ?? []).some(cron => !cron.recurring) || tasks.some(task => task.type !== 'shell' && task.type !== 'monitor')
  const over: Work = { state: 'stopped', at: t }
  if (!isDone && comesBack) over.freeAt = PENDING
  else if (!isDone && tasks.length > 0) {
    over.freeAt = t + LEFT_RUNNING_MS
    over.shells = tasks.map(task => task.id)
  }
  await update($, work, () => over)
  if (isPause) return resetsAt > t ? waitForReset($, t, resetsAt + AFTER_RESET_MS) : goOnAt($, t + AFTER_RESET_MS, 'limit')

  // Nothing but such a shell brings Claude back: at night it is asked then.
  const isAwaited = over.shells !== undefined && (await isAlone($)) && !(await read($, queue)).some(item => item.isNext && !item.isHeld)
  if (isAwaited) await goOnAt($, t + LEFT_RUNNING_MS, 'quiet')
}
