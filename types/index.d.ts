export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Context = { tokens?: number; window: number; percent?: number }
// One reading of the account's limits and when it was taken: every session
// shares the newest through the store.
export type Reading = { at: number; limits: Limit[] }
// A message held back: sent as the person's own once `dueAt` has come.
// `isHeld` marks one whose time passed while the session was not running,
// or that failed to go: it waits for the person's word instead of going out
// late. `id` tells it from the others waiting in the same session.
// `isReset` marks one sent "after a reset", and the next such message waits
// for the reset after it: `waitsFor` names the one before it in that chain,
// still waiting; `after` is when that one went. Either way `dueAt` stays at
// the far future until the reset is known.
export type Later = {
  id: number
  text: string
  dueAt: number
  isHeld?: boolean
  isReset?: boolean
  waitsFor?: number
  after?: number
}
// The wait picked before the message was written: the next prompt the person
// sends is held for `ms`, until `at`, or for the next reset in the chain.
export type Armed = { ms?: number; at?: number; isReset?: boolean }
// The session's own switches, behind the ⚙ button. `weekCap`: past this
// share of the week nothing goes on by itself; null for no cap.
export type ModeSettings = { autoContinue: boolean; autonomous: boolean; weekCap: number | null }
// A continuation waiting for its time: after a limit's reset, or a short
// pause after an API error.
export type Resume = { at: number; why: 'limit' | 'error' }
// What the unattended modes did since the person last looked.
export type Night = {
  since: number
  resumes: number
  nudges: number
  questions: string[]
  isDone?: boolean
  stop?: string
}
// Since the last nudge or continuation: tool calls made, stops in a row with
// none, when the last continuation went and how many failed right after it.
export type Streak = { tools: number; idle: number; resumedAt: number; fails: number }

declare module 'claude-code' {
  interface PluginState {
    'limits-countdown': {
      limits: Limit[]
      limitsAt: number
      now: number
      context: Context | null
      compactedTo: number | null
      isConfirming: boolean
      isCompacting: boolean
      // 0.9.0: every message waiting, soonest first (0.8 held one, as `later`)
      queue: Later[]
      armed: Armed | null
      isPicking: boolean
      isTyping: boolean
      settings: ModeSettings
      isSetting: boolean
      resume: Resume | null
      night: Night | null
      isShowingQuestions: boolean
      streak: Streak
    }
  }
}
