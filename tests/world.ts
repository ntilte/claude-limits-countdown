import { mock, test as kitTest } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'
import type { On, SessionContextUsage, SessionRateLimit } from 'claude-code'

import type { ModeSettings } from '../types'

// On a busy computer a test of milliseconds may wait seconds for its turn.
export const test = (name: string, body: TestBody) => kitTest(name, { timeoutMs: 60_000 }, body)

export const NOW = Date.parse('2026-10-16T17:06:00Z')
export const MIN = 60_000
export const TICK = 15_000

export const LIMITS: SessionRateLimit[] = [
  { kind: 'seven_day', percentUsed: 5, resetsAt: '2026-10-19T23:00:00Z' },
  { kind: 'five_hour', percentUsed: 8, resetsAt: '2026-10-16T20:00:00Z' },
]
export const SPENT_SESSION: SessionRateLimit[] = [
  { kind: 'five_hour', percentUsed: 100, resetsAt: '2026-10-16T20:00:00Z' },
  { kind: 'seven_day', percentUsed: 40, resetsAt: '2026-10-19T23:00:00Z' },
]

export const FILLED: SessionContextUsage = { tokens: 120_000, window: 1_000_000, percent: 12 }

export const BAND = {
  plugin: 'limits-countdown',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 9 },
    view: {},
  },
} as const

export const START = { cwd: 'C:/', surface: 'desktop', isInteractive: true } as const
export const LATER_TEXT = /^(Через \d|Меньше чем|Отправляю|Не ушло|Напиши|После|Когда закончит|Следом)/

type Drawn = { key?: string; type?: string; props?: Record<string, unknown>; children?: readonly unknown[] }
// The words in sight, and those of the card that shows under the pointer.
export function wordsOf(node: unknown): { seen: string[]; card: string[] } {
  if (typeof node !== 'object' || node === null) return { seen: [], card: [] }
  const { type, props = {}, children = [] } = node as Drawn
  if (type === 'Text') return { seen: [children.filter(child => typeof child === 'string' || typeof child === 'number').join('')], card: [] }
  const parts = children.map(wordsOf)
  const seen = parts.flatMap(part => part.seen)
  const card = parts.flatMap(part => part.card)
  return props.display === 'none' ? { seen: [], card: [...seen, ...card] } : { seen, card }
}
// The rows of waiting messages on the desktop: when, the text, the pictures.
export async function queueRows(ui: { findAll(what: { type: 'Box' }): Promise<readonly unknown[]> }): Promise<{ seen: string[]; card: string[] }[]> {
  return (await ui.findAll({ type: 'Box' })).filter(box => /^later-item-\d+-text$/.test((box as Drawn).key ?? '')).map(wordsOf)
}

// A command typed by the person, as the engine stamps it.
export const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const

// What a key of the store holds when it cannot be read.
export const LOCKED = 'locked'

// The world beneath the mod: a clock, the store file every session reads (a
// test writes it as another session would), the account's usage, what the
// session is doing, and the rows only Claude reads.
export function world(
  on: On,
  rateLimits: SessionRateLimit[],
  stored: Record<string, unknown> = {},
  context: SessionContextUsage = { window: 200_000 },
) {
  // The mod wakes every 15 seconds. `skip` leaps over a long wait and wakes it
  // once at the end, where `clock.advance` would wake it hundreds of times.
  let leapt = 0
  const leaping = ((event: string, hook: (...args: unknown[]) => { value: number }) =>
    (on as (event: string, hook: unknown) => unknown)(
      event,
      event === 'clock.now' ? (...args: unknown[]) => ({ value: hook(...args).value + leapt }) : hook,
    )) as unknown as On
  const clock = mock.clock(leaping, { now: NOW })
  const skip = async (ms: number) => {
    leapt += ms - TICK
    await clock.advance(TICK)
  }
  const store: Record<string, unknown> = { ...stored }
  // As the engine keeps it: a version for each key, for a write under a condition.
  const versionOf = (key: string) => (store[key] === undefined ? 0 : JSON.stringify(store[key]).length)
  on('store.get', ($, e) =>
    store[e.key] === LOCKED ? { deny: LOCKED } : { value: store[e.key], ...(e.isVersioned ? { version: versionOf(e.key) } : {}) },
  )
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('store.set', ($, e) => {
    if (e.ifVersion !== undefined && e.ifVersion !== versionOf(e.key)) return { value: { isSet: false, version: versionOf(e.key) } }
    store[e.key] = e.value
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: versionOf(e.key) } }
  })
  on('store.delete', ($, e) => {
    delete store[e.key]
    return { value: undefined }
  })
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  const usage = { context, rateLimits }
  on('session.usage', () => ({ value: { startedAt: NOW, ...usage } }))
  const session: { status: 'busy' | 'waiting' | 'idle' } = { status: 'idle' }
  on('session.id', () => ({ value: 'one' }))
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: session.status } } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('session.stop', ($, e) => ({ isTurnRunning: e.isTurnRunning }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  // The engine beneath the classic hooks: no settings hook, a tool that ran.
  on('classic.StopFailure', () => ({}))
  on('classic.Stop', () => ({}))
  on('classic.PermissionRequest', () => ({}))
  on('tool.call', () => ({ result: {} }))
  const toasts: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  const rows = mock.session(on)
  const told = () =>
    rows.appended().map(({ message }) => message.content.map(block => ('text' in block ? String(block.text) : '')).join(''))
  return { clock, skip, store, usage, session, told, toasts }
}

type Ending = {
  reply?: string
  isIdle?: boolean
  tasks?: readonly { type: string }[]
  crons?: readonly { recurring: boolean }[]
}

// A turn of the main conversation, from its start to Claude stopping of
// itself. The answer to that stop: a `block` sends Claude on.
export async function turn($: Engine, { reply = 'Сделано.', isIdle = false, tasks = [], crons = [] }: Ending = {}) {
  await $.turn.start({ text: '', turnId: 'turn' })
  return finish($, { reply, isIdle, tasks, crons })
}

export async function finish($: Engine, { reply = 'Сделано.', isIdle = false, tasks = [], crons = [] }: Ending = {}) {
  if (!isIdle) await $.tool.call({ tool: 'Bash', command: 'ls' })
  const stopped = await $.classic.Stop({
    stop_hook_active: false,
    last_assistant_message: reply,
    background_tasks: tasks.map((task, i) => ({ id: `task-${i}`, ...task })),
    session_crons: crons,
  } as never)
  if (stopped.block === undefined) {
    await $.turn.complete({ answer: reply, durationMs: 1, isAborted: false, turnId: 'turn', reason: 'answer' })
  }
  return stopped
}

// The person's own message, typed and sent.
export const say = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })

// What a session kept of its switches and of the night.
export function modes({ away = null, night = null, ...switches }: Partial<ModeSettings> & { away?: unknown; night?: unknown }) {
  return { 'mode:one': { settings: { autoContinue: false, weekCap: 90, ...switches }, away, resume: null, night, isChosen: true } }
}
export const ASLEEP = { since: NOW }

// The prompt box and what was sent as the person's own.
export function composer(on: On, draft = '') {
  const box = { text: draft }
  const sent: string[] = []
  on('prompt.read', () => ({ value: { text: box.text, cursor: box.text.length } }))
  on('prompt.fill', ($, e) => {
    box.text = e.mode === 'append' ? box.text + e.text : e.text
    return { isFilled: true, text: box.text, cursor: box.text.length }
  })
  on('prompt.submit', ($, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  return { box, sent }
}
