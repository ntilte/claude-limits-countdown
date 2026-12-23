import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Away, ModeSettings, Night, Resume, Work } from '../types'
import { isNews, nearLimits, nextReset, overCap, plain, spentUntil, warnedOf } from './limits'
import { DAY_NOTE, NIGHT_NOTE, NUDGE, nearNote, questionsNote, tell } from './notes'
import { mergeQuestions, questionsOf } from './questions'
import { AFTER_RESET_MS, LATE_MS, MIN_MS, NO_SETTINGS, NO_STREAK, NO_WORK, PENDING, PRESSED, SETTLING_MS, sessionKey } from './state'

const limits = atom({ plugin: 'limits-countdown', key: 'limits' } as const, [])
const queue = atom({ plugin: 'limits-countdown', key: 'queue' } as const, [])
const settings = atom({ plugin: 'limits-countdown', key: 'settings' } as const, NO_SETTINGS)
const away = atom({ plugin: 'limits-countdown', key: 'away' } as const, null)
const work = atom({ plugin: 'limits-countdown', key: 'work' } as const, NO_WORK)
const warned = atom({ plugin: 'limits-countdown', key: 'warned' } as const, {})
const isStopped = atom({ plugin: 'limits-countdown', key: 'isStopped' } as const, false)
const resume = atom({ plugin: 'limits-countdown', key: 'resume' } as const, null)
const night = atom({ plugin: 'limits-countdown', key: 'night' } as const, null)
const streak = atom({ plugin: 'limits-countdown', key: 'streak' } as const, NO_STREAK)

// A failure this soon after a continuation counts as the continuation failing.
const QUICK_MS = 3 * MIN_MS
const MAX_QUICK_FAILS = 3
const ERROR_PAUSE_MS = 5 * MIN_MS
// A limit hit with no reset time known: try again after this.
const UNKNOWN_RESET_MS = 30 * MIN_MS
// Stops in a row with no tool call in between before the agent is let be.
const MAX_IDLE_STOPS = 2
const MAX_NUDGES = 50
// A message of the queue due this close to a continuation carries the work on.
const QUEUE_SLACK_MS = 5 * MIN_MS
// A shell still running this long after Claude stopped is a server left on,
// not work it waits for: of 84 shells started in three weeks none that ended
// took an hour.
const LEFT_RUNNING_MS = 60 * MIN_MS
const RETRYABLE = new Set(['overloaded', 'server_error', 'unknown', 'max_output_tokens'])
export const CAPS: readonly (number | null)[] = [80, 90, 95, null]
const DONE = /(ГОТОВО|DONE)[\s.!*_`]*$/

const RESUME_TEXT: Record<Resume['why'], string> = {
  limit: 'Лимит сбросился. Продолжай с того места, где остановился.',
  error: 'Была ошибка API. Продолжай с того места, где остановился.',
}

const FRESH_NIGHT = (since: number): Night => ({ since, resumes: 0, nudges: 0, sent: 0, refusals: 0, questions: [] })

const numberOf = (value: unknown) => (typeof value === 'number' ? value : 0)

function settingsOf(value: unknown): ModeSettings | null {
  if (typeof value !== 'object' || value === null) return null
  const { autoContinue, weekCap } = value as ModeSettings
  return { autoContinue: autoContinue === true, weekCap: typeof weekCap === 'number' ? weekCap : null }
}

// 0.10 had an autonomous switch among the settings, which stayed on until it
// was flipped back: a session left in it is asleep until the person writes.
function awayOf(value: unknown, before: unknown): Away | null {
  if (typeof value === 'object' && value !== null && typeof (value as Away).since === 'number') {
    return { since: (value as Away).since }
  }
  return (before as { autonomous?: unknown } | null | undefined)?.autonomous === true ? { since: 0 } : null
}

function resumeOf(value: unknown): Resume | null {
  if (typeof value !== 'object' || value === null) return null
  const { at, why } = value as Resume
  return typeof at === 'number' && (why === 'limit' || why === 'error') ? { at, why } : null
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
  try {
    await $.store.set(await sessionKey($, 'mode'), {
      settings: await read($, settings),
      away: await read($, away),
      resume: await read($, resume),
      night: await read($, night),
    })
  } catch {
    // kept for this run only
  }
}

export async function restoreMode($: EngineInterface, t: number) {
  try {
    const kept = await $.store.get(await sessionKey($, 'mode'))
    if (typeof kept !== 'object' || kept === null) return
    const { settings: s, away: a, resume: r, night: n } = kept as Record<string, unknown>
    const switches = settingsOf(s)
    if (switches !== null) await update($, settings, () => switches)
    const sleeping = awayOf(a, s)
    if (sleeping !== null) await update($, away, () => sleeping)
    const log = nightOf(n)
    if (log !== null) await update($, night, () => log)
    const waiting = resumeOf(r)
    if (waiting !== null && waiting.at >= t - LATE_MS) await update($, resume, () => waiting)
    else if (waiting !== null) {
      await update($, night, n => ({ ...(n ?? FRESH_NIGHT(t)), stop: 'Продолжение не состоялось: приложение было закрыто.' }))
      await saveMode($)
    }
  } catch {
    // the switches start off
  }
}

// The switches and «Я спать» in the conversation that /clear has just begun,
// which knows nothing of the night yet.
export async function moveMode($: EngineInterface, switches: ModeSettings, sleeping: Away | null) {
  if (sleeping === null && !switches.autoContinue && switches.weekCap === null) return
  await update($, settings, () => switches)
  await update($, away, () => sleeping)
  await saveMode($)
  if (sleeping !== null) await tell($, NIGHT_NOTE)
}

export async function setSettings($: EngineInterface, change: (s: ModeSettings) => ModeSettings) {
  const before = await read($, settings)
  const after = await update($, settings, change)
  await saveMode($)
  if (after.autoContinue && !before.autoContinue) await pickUp($)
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

const capText = (week: number, cap: number) => `Неделя на ${week}%, дальше сам не продолжаю (потолок ${cap}%).`

// The work goes on by itself past a limit: the switch says so, the person
// sleeps, or a message waits for Claude to finish what it could not.
async function goesOn($: EngineInterface): Promise<boolean> {
  if ((await read($, settings)).autoContinue || (await read($, away)) !== null) return true
  return (await read($, queue)).some(item => item.isNext && !item.isHeld)
}

// «Я спать»: from now on Claude works alone. A night starts with a clean log,
// and picks up a turn that a limit had cut before the button was pressed.
export async function fallAsleep($: EngineInterface) {
  const t = await $.clock.now()
  await update($, away, () => ({ since: t }))
  await update($, streak, () => NO_STREAK)
  await update($, night, () => null)
  await saveMode($)
  await tell($, NIGHT_NOTE)
  await pickUp($)
}

export async function wakeUp($: EngineInterface) {
  if ((await read($, away)) === null) return
  await update($, away, () => null)
  await update($, streak, () => NO_STREAK)
  await saveMode($)
  await tell($, DAY_NOTE)
  $.ui.toast('С возвращением! Ночной режим выключен.')
}

const isSettling = (sleeping: Away, t: number) => t - sleeping.since < SETTLING_MS

// Nothing goes on by itself in the place of a person who is here.
export async function personStopped($: EngineInterface) {
  if ((await read($, resume)) !== null) await cancelResume($)
  await update($, streak, () => NO_STREAK)
}

// A sign of them later than the evening ends the night.
export async function personIsBack($: EngineInterface) {
  const sleeping = await read($, away)
  if (sleeping !== null && !isSettling(sleeping, await $.clock.now())) await wakeUp($)
}

// The person's own message. In the first hour after «Я спать» it still sets
// up the night, which then counts from it; later it ends the night. The
// morning's summary stays for this message and goes with the next one.
export async function personSpoke($: EngineInterface) {
  await personStopped($)
  const t = await $.clock.now()
  const sleeping = await read($, away)
  const summary = await read($, night)
  if (sleeping !== null && isSettling(sleeping, t)) {
    if (summary !== null) await clearNight($)
  } else {
    if (summary?.isSeen) await clearNight($)
    else if (summary !== null) {
      if (summary.questions.length > 0) await tell($, questionsNote(summary.questions))
      await log($, n => ({ ...n, isSeen: true }))
    }
    await personIsBack($)
  }
  await tellNear($, t)
}

// A turn of the main conversation began: how the last one ended is no news,
// and a continuation still waiting has been overtaken, by the app's own say.
// Should this turn hit the limit too, it is waited out anew.
export async function turnBegan($: EngineInterface) {
  const running: Work = { state: 'busy', at: await $.clock.now() }
  await update($, work, () => running)
  if ((await read($, resume)) !== null) await cancelResume($)
  const summary = await read($, night)
  if (summary === null || (!summary.isDone && summary.stop === undefined)) return
  await log($, ({ isDone: _, stop: __, ...rest }) => rest)
}

// A turn that ended in no other way the mod hears of: stopped by hand.
export async function turnEnded($: EngineInterface) {
  const cut: Work = { state: 'fresh', at: await $.clock.now() }
  await update($, work, last => (last.state === 'busy' ? cut : last))
}

// Claude is told when a limit has come a step nearer than it knows: once a
// step, or it would repeat the warning to the person in every reply.
async function tellNear($: EngineInterface, t: number) {
  const near = nearLimits(await read($, limits), t)
  if (!isNews(near, await read($, warned))) return
  await update($, warned, () => warnedOf(near))
  await tell($, nearNote(near, t, { goesOn: await goesOn($), isHere: (await read($, away)) === null }))
}

// A reading came: with no turn under way it waits for the person's message.
export async function warnNear($: EngineInterface) {
  if ((await read($, work)).state === 'busy') await tellNear($, await $.clock.now())
}

// The conversation was summed up, and what Claude was told went with it.
export async function wasCompacted($: EngineInterface) {
  await update($, warned, () => ({}))
  if ((await read($, away)) !== null) await tell($, NIGHT_NOTE)
}

export async function countTool($: EngineInterface) {
  if ((await read($, away)) === null) return
  await update($, streak, run => ({ ...run, tools: run.tools + 1 }))
}

// The turn died on an API error.
export async function turnFailed($: EngineInterface, error: string) {
  const failed: Work = { state: 'failed', at: await $.clock.now(), error }
  await update($, work, () => failed)
  await waitAndGoOn($, error, failed.at)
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
  const run = await read($, streak)
  const fails = run.resumedAt > 0 && t - run.resumedAt < QUICK_MS ? run.fails + 1 : 0
  await update($, streak, r => ({ ...r, fails }))
  if (fails >= MAX_QUICK_FAILS) {
    return halt($, 'Claude несколько раз подряд упал сразу после продолжения. Жду тебя.')
  }

  if (error === 'rate_limit') {
    let list = await read($, limits)
    try {
      const fresh = plain((await $.session.usage()).rateLimits)
      if (fresh.length > 0) list = fresh
    } catch {
      // the last reading stands
    }
    const { weekCap } = await read($, settings)
    const week = overCap(list, weekCap)
    if (week !== null && weekCap !== null) return halt($, capText(week, weekCap))
    const reset = nextReset(list, t)
    const isLongOver = t - failedAt > UNKNOWN_RESET_MS
    const at = reset !== null ? reset.at + AFTER_RESET_MS : isLongOver ? t : t + UNKNOWN_RESET_MS
    await update($, resume, () => ({ at, why: 'limit' }))
    return saveMode($)
  }
  if (RETRYABLE.has(error)) {
    await update($, resume, () => ({ at: t + ERROR_PAUSE_MS, why: 'error' }))
    return saveMode($)
  }
  return halt($, `Claude остановился на ошибке (${error}), сам не продолжаю.`)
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
  const week = overCap(await read($, limits), weekCap)
  if (!isForced && week !== null && weekCap !== null) return halt($, capText(week, weekCap))

  // Whoever clears it sends it, so that it never goes twice.
  let isMine = false
  await update($, resume, last => {
    isMine = last !== null
    return null
  })
  if (!isMine) return
  await update($, streak, run => ({ ...run, resumedAt: t, tools: 0, idle: 0 }))
  await log($, n => ({ ...n, resumes: n.resumes + 1 }))
  try {
    const sent = await $.prompt.submit({ text: RESUME_TEXT[waiting.why], asUser: true, ...(isForced ? { consent: PRESSED } : {}) })
    if (sent.drop !== undefined) throw new Error(sent.drop)
    if (isForced) await update($, isStopped, () => false)
  } catch (err) {
    await log($, n => ({ ...n, resumes: n.resumes - 1 }))
    await halt($, `Не получилось продолжить: ${err instanceof Error ? err.message : String(err)}`)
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
  background_tasks?: readonly { type: string }[]
  session_crons?: readonly { recurring: boolean }[]
}

const replyOf = (e: Stopped) => (e.last_assistant_message ?? '').trim()

// The agent stopped of itself. While the person sleeps it is sent on with a
// word that it is alone, unless it wrote ГОТОВО, waits for work of its own, or
// stopped twice in a row without doing anything.
export async function nudgeOf($: EngineInterface, e: Stopped): Promise<string | null> {
  if ((await read($, away)) === null) return null
  const asked = questionsOf(replyOf(e))
  if (asked.length > 0) await log($, n => ({ ...n, questions: mergeQuestions(asked, n.questions) }))
  if (DONE.test(replyOf(e))) {
    await log($, n => ({ ...n, isDone: true }))
    return null
  }
  if ((e.background_tasks?.length ?? 0) > 0 || (e.session_crons?.length ?? 0) > 0) return null

  const t = await $.clock.now()
  const list = await read($, limits)
  // A spent limit is waited out, not pushed against.
  if (spentUntil(list, t) !== null) return null
  const { weekCap } = await read($, settings)
  const week = overCap(list, weekCap)
  if (week !== null && weekCap !== null) {
    await halt($, capText(week, weekCap))
    return null
  }
  if (((await read($, night))?.nudges ?? 0) >= MAX_NUDGES) {
    await halt($, `Подтолкнул ${MAX_NUDGES} раз, дальше не продолжаю. Жду тебя.`)
    return null
  }

  const run = await read($, streak)
  const idle = run.tools === 0 ? run.idle + 1 : 0
  if (idle >= MAX_IDLE_STOPS) {
    await update($, streak, r => ({ ...r, tools: 0, idle: 0 }))
    await halt($, 'Claude остановился и не продолжает, ждёт тебя.')
    return null
  }
  await update($, streak, r => ({ ...r, tools: 0, idle }))
  await log($, n => ({ ...n, nudges: n.nudges + 1 }))
  return NUDGE
}

// The turn is over. Claude is done at once if nothing of its own is still
// running, or if it said so itself; a wakeup or a helper will bring it back,
// and so will a shell, unless that is a server left on.
export async function turnStopped($: EngineInterface, e: Stopped) {
  const t = await $.clock.now()
  const tasks = e.background_tasks ?? []
  const isDone = (await read($, away)) !== null && DONE.test(replyOf(e))
  const comesBack =
    (e.session_crons ?? []).some(cron => !cron.recurring) || tasks.some(task => task.type !== 'shell' && task.type !== 'monitor')
  const over: Work = { state: 'stopped', at: t }
  if (!isDone && comesBack) over.freeAt = PENDING
  else if (!isDone && tasks.length > 0) over.freeAt = t + LEFT_RUNNING_MS
  await update($, work, () => over)
}
