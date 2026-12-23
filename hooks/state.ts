import type { EngineInterface } from 'claude-code'

import type { ModeSettings, Streak, Work } from '../types'

// The values each file keeps in `$.state` are declared in that file, as the
// engine's scan reads them there; these are the starting values they share.
export const NO_SETTINGS: ModeSettings = { autoContinue: false, weekCap: null }
export const NO_STREAK: Streak = { tools: 0, idle: 0, resumedAt: 0, fails: 0 }
export const NO_WORK: Work = { state: 'fresh', at: 0 }

export const MIN_MS = 60_000
// A message or continuation whose time passed this long ago while the
// session was not running no longer goes unasked.
export const LATE_MS = 10 * MIN_MS
// A reset is read a little late, so what waits for one goes after it.
export const AFTER_RESET_MS = MIN_MS
// The time of a message waiting for something with no time known yet.
export const PENDING = Number.MAX_SAFE_INTEGER
// People still write for a while after they said good night: this long after
// «Я спать» their messages set up the night, later ones mean they are back.
export const SETTLING_MS = 60 * MIN_MS

// The person pressed «Сейчас»: their own act, which the engine takes even after
// Stop, when it takes nothing that a mod sends by itself.
export const PRESSED = 'Нажал «Сейчас»'

// A key of this session's own in the store, kept across a restart of the app.
export async function sessionKey($: EngineInterface, name: string): Promise<string> {
  return `${name}:${await $.session.id()}`
}
