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
// `isNext` marks one sent once Claude is done with what it is doing, several
// of them one after another; `dueAt` stays at the far future until then too.
export type Later = {
  id: number
  text: string
  dueAt: number
  isHeld?: boolean
  isReset?: boolean
  waitsFor?: number
  after?: number
  isNext?: boolean
}
// The wait picked before the message was written: the next prompt the person
// sends is held for `ms`, until `at`, for the next reset in the chain, or
// until Claude is done. `isWritten`: it stands in the prompt box already, and
// only has to be sent by the person's own hand.
export type Armed = { ms?: number; at?: number; isReset?: boolean; isNext?: boolean; isWritten?: boolean }
// The session's own switches, behind the ⚙ button. `weekCap`: past this
// share of the week nothing goes on by itself; null for no cap.
export type ModeSettings = { autoContinue: boolean; weekCap: number | null }
// «Я спать» is on, pressed at `since`: Claude works alone until the person is
// back. 0 for a session that 0.10 left in its autonomous mode.
export type Away = { since: number }
// What Claude is doing, as this session last heard: nothing yet (`fresh`), a
// turn (`busy`), or how the last turn ended: of itself (`stopped`), with work of
// its own to wait for until `freeAt`, or on an API error (`failed`).
export type Work = { state: 'fresh' | 'busy' | 'stopped' | 'failed'; at: number; freeAt?: number; error?: string }
// How near a limit Claude was last told it is: by the limit's kind, for the
// window that resets at `resetsAt`.
export type Warned = { [kind: string]: { level: number; resetsAt: number } }
// A continuation waiting for its time: after a limit's reset, or a short
// pause after an API error.
export type Resume = { at: number; why: 'limit' | 'error' }
// What went on by itself since the person last looked. `isSeen` once they
// wrote with it on the screen: their next message clears it.
export type Night = {
  since: number
  resumes: number
  nudges: number
  sent: number
  refusals: number
  questions: string[]
  isDone?: boolean
  isSeen?: boolean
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
      // 0.9.0: every message waiting, in the band's order (0.8 held one, as `later`)
      queue: Later[]
      armed: Armed | null
      isPicking: boolean
      isTyping: boolean
      // Someone pressed Stop and the person has sent nothing since, «Сейчас»
      // included: until they do, the engine refuses what a mod sends by itself.
      isStopped: boolean
      settings: ModeSettings
      isSetting: boolean
      away: Away | null
      work: Work
      warned: Warned
      resume: Resume | null
      night: Night | null
      isShowingQuestions: boolean
      streak: Streak
    }
  }
}
