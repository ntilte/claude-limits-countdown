export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Context = { tokens?: number; window: number; percent?: number }
// One reading of the account's limits and when it was taken: every session
// shares the newest through the store. `others`: the newest of the other
// accounts used on this computer.
export type Reading = { at: number; limits: Limit[]; others?: Reading[] }
// What the sessions of this computer spent in one window of a limit, while it
// went from `from` to `to` percent: dollars at the API's prices, tokens, and how
// many of those were new rather than read again from the cache. `week`: when
// the account's week resets, which tells its windows from another account's.
// `told`: the person knows that the limit is more or less than usual.
export type Spent = {
  kind: string
  resetsAt: number
  week: number
  from: number
  to: number
  usd: number
  tokens: number
  fresh: number
  told?: 'more' | 'less'
}
export type Unsaved = { usd: number; tokens: number; fresh: number }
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
// `pictures`: files of the pictures sent with it. `madeAt`: when it was put
// off, which with the `id` tells it from every other message of every chat.
export type Later = {
  id: number
  text: string
  dueAt: number
  isHeld?: boolean
  isReset?: boolean
  waitsFor?: number
  after?: number
  isNext?: boolean
  pictures?: string[]
  madeAt?: number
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
// back.
export type Away = { since: number }
// What Claude is doing, as this session last heard: nothing yet (`fresh`), a
// turn (`busy`), or how the last turn ended: of itself (`stopped`), with work of
// its own to wait for until `freeAt`, or on an API error (`failed`). `shells`:
// the ones that wait is for, which past it are servers left on.
export type Work = { state: 'fresh' | 'busy' | 'stopped' | 'failed'; at: number; freeAt?: number; shells?: string[]; error?: string }
// How near a limit Claude was last told it is: by the limit's kind, for the
// window that resets at `resetsAt`.
export type Warned = { [kind: string]: { level: number; resetsAt: number } }
// A continuation waiting for its time: after a limit's reset, a pause after an
// API error, or an hour of nothing but a shell still running. `madeAt`: when it
// was set, which tells it from the others of its chat.
export type Resume = { at: number; why: 'limit' | 'error' | 'quiet'; madeAt?: number }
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
// none, when the last continuation went (0 once it is known how it fared) and
// how many in a row failed right away.
export type Streak = { tools: number; idle: number; resumedAt: number; fails: number }

declare module 'claude-code' {
  interface PluginState {
    'limits-countdown': {
      limits: Limit[]
      limitsAt: number
      now: number
      // The session's cost as last heard, what of it is not in the store yet, and
      // what the store holds.
      costSeen: number | null
      unsaved: Unsaved
      spent: Spent[]
      isShowingSpent: boolean
      context: Context | null
      compactedTo: number | null
      isConfirming: boolean
      isCompacting: boolean
      // 0.9.0: every message waiting, in the band's order (0.8 held one, as `later`)
      queue: Later[]
      armed: Armed | null
      // The message just taken out of the prompt box: a picture left there may follow it.
      taken: { id: number; at: number } | null
      // The pictures that came with a /later, on their way to it.
      handed: string[]
      // Whether the messages past the first few are in sight too.
      isShowingQueue: boolean
      isPicking: boolean
      isTyping: boolean
      // Someone pressed Stop and the person has sent nothing since, «Сейчас»
      // included: until they do, the engine refuses what a mod sends by itself.
      isStopped: boolean
      settings: ModeSettings
      isSetting: boolean
      away: Away | null
      // Claude's last word from the mod was that the person sleeps.
      knowsNight: boolean
      work: Work
      warned: Warned
      resume: Resume | null
      night: Night | null
      isShowingQuestions: boolean
      streak: Streak
      // When Claude's present step began: a message sent since then comes with its end.
      stepAt: number
      // The shells that turned out to be servers left on.
      leftOn: string[]
    }
  }
}
