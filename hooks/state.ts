import type { EngineInterface } from 'claude-code'

import type { ModeSettings, Streak } from '../types'

// The values each file keeps in `$.state` are declared in that file, as the
// engine's scan reads them there; these are the starting values they share.
export const NO_SETTINGS: ModeSettings = { autoContinue: false, autonomous: false, weekCap: 90 }
export const NO_STREAK: Streak = { tools: 0, idle: 0, resumedAt: 0, fails: 0 }

export const MIN_MS = 60_000
// A message or continuation whose time passed this long ago while the
// session was not running no longer goes unasked.
export const LATE_MS = 10 * MIN_MS
// A reset is read a little late, so what waits for one goes after it.
export const AFTER_RESET_MS = MIN_MS
// The time of a message waiting for a reset that is not known yet.
export const PENDING = Number.MAX_SAFE_INTEGER

// A key of this session's own in the store, kept across a restart of the app.
export async function sessionKey($: EngineInterface, name: string): Promise<string> {
  return `${name}:${await $.session.id()}`
}
