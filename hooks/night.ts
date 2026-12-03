import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { ModeSettings, Night, Resume } from '../types'
import { nextReset, overCap, plain, spentUntil } from './limits'
import { AFTER_RESET_MS, LATE_MS, MIN_MS, NO_SETTINGS, NO_STREAK, sessionKey } from './state'

const limits = atom({ plugin: 'limits-countdown', key: 'limits' } as const, [])
const queue = atom({ plugin: 'limits-countdown', key: 'queue' } as const, [])
const settings = atom({ plugin: 'limits-countdown', key: 'settings' } as const, NO_SETTINGS)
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
const RETRYABLE = new Set(['overloaded', 'server_error', 'unknown', 'max_output_tokens'])
export const CAPS: readonly (number | null)[] = [80, 90, 95, null]
const DONE = /(ГОТОВО|DONE)[.!]?\s*$/

const RESUME_TEXT: Record<Resume['why'], string> = {
  limit: 'Лимит сбросился. Продолжай с того места, где остановился.',
  error: 'Была ошибка API. Продолжай с того места, где остановился.',
}

export const AUTONOMOUS_PROMPT = [
  'Пользователь сейчас недоступен и не ответит до своего возвращения. Работай автономно:',
  'не задавай вопросов и не жди подтверждений, принимай разумные решения сам и продолжай задачу.',
  'Вопросы, которые хотел бы задать, не задавай, а перечисли в конце последнего ответа под заголовком «Вопросы на потом».',
  'Когда задача полностью выполнена, последней строкой ответа напиши ГОТОВО.',
].join(' ')

export const AWAY_ANSWER =
  'Пользователь сейчас недоступен и не ответит. Выбери разумный вариант сам, добавь этот вопрос в «Вопросы на потом» и продолжай работу.'

const NUDGE =
  'Пользователь сейчас недоступен. Если задача не закончена, продолжай сам, не дожидаясь ответа: прими разумное решение, а вопрос добавь в «Вопросы на потом». Если всё сделано, напиши последней строкой ГОТОВО.'

const FRESH_NIGHT = (since: number): Night => ({ since, resumes: 0, nudges: 0, questions: [] })

function settingsOf(value: unknown): ModeSettings | null {
  if (typeof value !== 'object' || value === null) return null
  const { autoContinue, autonomous, weekCap } = value as ModeSettings
  return {
    autoContinue: autoContinue === true,
    autonomous: autonomous === true,
    weekCap: typeof weekCap === 'number' || weekCap === null ? weekCap : 90,
  }
}

function resumeOf(value: unknown): Resume | null {
  if (typeof value !== 'object' || value === null) return null
  const { at, why } = value as Resume
  return typeof at === 'number' && (why === 'limit' || why === 'error') ? { at, why } : null
}

function nightOf(value: unknown): Night | null {
  if (typeof value !== 'object' || value === null) return null
  const { since, resumes, nudges, questions, isDone, stop } = value as Night
  if (typeof since !== 'number' || typeof resumes !== 'number' || typeof nudges !== 'number') return null
  return {
    since,
    resumes,
    nudges,
    questions: Array.isArray(questions) ? questions.filter((q): q is string => typeof q === 'string') : [],
    ...(isDone === true ? { isDone: true } : {}),
    ...(typeof stop === 'string' ? { stop } : {}),
  }
}

// The switches, a waiting continuation and the night's log outlive a
// restart of the app, as the queue does.
export async function saveMode($: EngineInterface) {
  try {
    await $.store.set(await sessionKey($, 'mode'), {
      settings: await read($, settings),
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
    const { settings: s, resume: r, night: n } = kept as Record<string, unknown>
    const switches = settingsOf(s)
    if (switches !== null) await update($, settings, () => switches)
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

export async function setSettings($: EngineInterface, change: (s: ModeSettings) => ModeSettings) {
  await update($, settings, change)
  await saveMode($)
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

// The person is back at the prompt: whatever waited on their behalf stops.
export async function personSpoke($: EngineInterface) {
  if ((await read($, resume)) !== null) await cancelResume($)
  await update($, streak, () => NO_STREAK)
}

export async function countTool($: EngineInterface) {
  if (!(await read($, settings)).autonomous) return
  await update($, streak, run => ({ ...run, tools: run.tools + 1 }))
}

// The turn died on an API error: with auto-continue on, wait for the reset
// (a limit) or a short pause (a passing error) and go on then.
export async function onFailure($: EngineInterface, error: string) {
  const s = await read($, settings)
  if (!s.autoContinue) return
  const t = await $.clock.now()
  const run = await read($, streak)
  const fails = run.resumedAt > 0 && t - run.resumedAt < QUICK_MS ? run.fails + 1 : 0
  await update($, streak, r => ({ ...r, fails }))
  if (fails >= MAX_QUICK_FAILS) {
    return halt($, 'Агент несколько раз подряд упал сразу после продолжения. Жду тебя.')
  }

  if (error === 'rate_limit') {
    let list = await read($, limits)
    try {
      const fresh = plain((await $.session.usage()).rateLimits)
      if (fresh.length > 0) list = fresh
    } catch {
      // the last reading stands
    }
    const week = overCap(list, s.weekCap)
    if (week !== null && s.weekCap !== null) return halt($, capText(week, s.weekCap))
    const reset = nextReset(list, t)
    await update($, resume, () => ({ at: reset === null ? t + UNKNOWN_RESET_MS : reset.at + AFTER_RESET_MS, why: 'limit' }))
    return saveMode($)
  }
  if (RETRYABLE.has(error)) {
    await update($, resume, () => ({ at: t + ERROR_PAUSE_MS, why: 'error' }))
    return saveMode($)
  }
  return halt($, `Агент остановился на ошибке (${error}), сам не продолжаю.`)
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
  const s = await read($, settings)
  const week = overCap(await read($, limits), s.weekCap)
  if (!isForced && week !== null && s.weekCap !== null) return halt($, capText(week, s.weekCap))

  await update($, resume, () => null)
  await update($, streak, run => ({ ...run, resumedAt: t, tools: 0, idle: 0 }))
  await log($, n => ({ ...n, resumes: n.resumes + 1 }))
  try {
    const sent = await $.prompt.submit({ text: RESUME_TEXT[waiting.why], asUser: true })
    if (sent.drop !== undefined) throw new Error(sent.drop)
  } catch (err) {
    $.ui.toast(`Не получилось продолжить: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export async function noteQuestions($: EngineInterface, asked: readonly string[]) {
  if (asked.length > 0) await log($, n => ({ ...n, questions: [...n.questions, ...asked] }))
}

type Stopped = {
  last_assistant_message?: string
  background_tasks?: readonly unknown[]
  session_crons?: readonly unknown[]
}

// The agent stopped of itself. In autonomous mode it is sent on with a word
// that it is alone, unless it wrote ГОТОВО, waits for work of its own, or
// stopped twice in a row without doing anything.
export async function nudgeOf($: EngineInterface, e: Stopped): Promise<string | null> {
  const s = await read($, settings)
  if (!s.autonomous) return null
  if ((e.background_tasks?.length ?? 0) > 0 || (e.session_crons?.length ?? 0) > 0) return null
  if (DONE.test((e.last_assistant_message ?? '').trim())) {
    await log($, n => ({ ...n, isDone: true }))
    return null
  }

  const t = await $.clock.now()
  const list = await read($, limits)
  // A spent limit is auto-continue's to wait out.
  if (spentUntil(list, t) !== null) return null
  const week = overCap(list, s.weekCap)
  if (week !== null && s.weekCap !== null) {
    await halt($, capText(week, s.weekCap))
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
    await halt($, 'Агент остановился и не продолжает, ждёт тебя.')
    return null
  }
  await update($, streak, r => ({ ...r, tools: 0, idle }))
  await log($, n => ({ ...n, nudges: n.nudges + 1 }))
  return NUDGE
}
