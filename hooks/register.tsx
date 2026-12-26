import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, SessionContextUsage } from 'claude-code'

import type { Armed, Context, Later, Limit, Reading } from '../types'
import {
  capitalized,
  contextMeter,
  describeContext,
  describeLimits,
  formatAt,
  formatShort,
  formatIn,
  limitMeters,
  parseDelay,
  picturesOf,
  preview,
  splitDelay,
  titleOf,
} from './format'
import { barOf, tileOf } from './icons'
import type { Icon } from './icons'
import { hasNewWindow, isSameAccount, nextReset, plain } from './limits'
import {
  CAPS,
  cancelResume,
  clearNight,
  countTool,
  fallAsleep,
  forgetOld,
  isAlone,
  moveMode,
  noteQuestion,
  noteRefusal,
  nudgeOf,
  personIsBack,
  personSpoke,
  personStopped,
  restoreMode,
  resumeDue,
  setSettings,
  tellMode,
  turnBegan,
  turnEnded,
  turnFailed,
  turnStopped,
  wakeUp,
  warnNear,
  wasCompacted,
} from './night'
import { nightDetails, nightParts, nightTitle, questionsCount } from './night-panel'
import { AWAY_ANSWER, NO_ONE_TO_ALLOW } from './notes'
import { keepPictures } from './pictures'
import {
  add,
  addedText,
  closePicker,
  edit,
  GRACE_MS,
  hasNext,
  hold,
  inOrder,
  isAtWork,
  isFree,
  moveQueue,
  nextCycle,
  nextDue,
  ordinalReset,
  queueOf,
  resolveChain,
  sendDue,
  takeBack,
  whenOf,
  whenShort,
} from './queue'
import {
  forgetCost,
  isUntold,
  noteCost,
  noteSeen,
  noteTokens,
  ratioOf,
  saveSpent,
  startCost,
  windowOf,
} from './spend'
import { chartOf, kindCards, kindLine, LIMIT_NAME, NOTHING_YET, spentCards, spentLine } from './spent-panel'
import { LATE_MS, MIN_MS, NO_SETTINGS, NO_WORK, SETTLING_MS, sessionKey } from './state'

const limits = atom({ plugin: 'limits-countdown', key: 'limits' } as const, [])
const limitsAt = atom({ plugin: 'limits-countdown', key: 'limitsAt' } as const, 0)
const now = atom({ plugin: 'limits-countdown', key: 'now' } as const, 0)
const context = atom({ plugin: 'limits-countdown', key: 'context' } as const, null)
const compactedTo = atom({ plugin: 'limits-countdown', key: 'compactedTo' } as const, null)
const isConfirming = atom({ plugin: 'limits-countdown', key: 'isConfirming' } as const, false)
const isCompacting = atom({ plugin: 'limits-countdown', key: 'isCompacting' } as const, false)
const queue = atom({ plugin: 'limits-countdown', key: 'queue' } as const, [])
const armed = atom({ plugin: 'limits-countdown', key: 'armed' } as const, null)
const taken = atom({ plugin: 'limits-countdown', key: 'taken' } as const, null)
const handed = atom({ plugin: 'limits-countdown', key: 'handed' } as const, [])
const isShowingQueue = atom({ plugin: 'limits-countdown', key: 'isShowingQueue' } as const, false)
const isPicking = atom({ plugin: 'limits-countdown', key: 'isPicking' } as const, false)
const isTyping = atom({ plugin: 'limits-countdown', key: 'isTyping' } as const, false)
const isStopped = atom({ plugin: 'limits-countdown', key: 'isStopped' } as const, false)
const settings = atom({ plugin: 'limits-countdown', key: 'settings' } as const, NO_SETTINGS)
const isSetting = atom({ plugin: 'limits-countdown', key: 'isSetting' } as const, false)
const away = atom({ plugin: 'limits-countdown', key: 'away' } as const, null)
const work = atom({ plugin: 'limits-countdown', key: 'work' } as const, NO_WORK)
const resume = atom({ plugin: 'limits-countdown', key: 'resume' } as const, null)
const night = atom({ plugin: 'limits-countdown', key: 'night' } as const, null)
const spent = atom({ plugin: 'limits-countdown', key: 'spent' } as const, [])
const isShowingSpent = atom({ plugin: 'limits-countdown', key: 'isShowingSpent' } as const, false)
const isShowingQuestions = atom({ plugin: 'limits-countdown', key: 'isShowingQuestions' } as const, false)

const STORED = 'reading'
const STORED_BEFORE = 'limits' // 0.5.0 kept the bare list, with no time
// The readings of other accounts kept beside it, and for how long.
const OTHERS_KEPT = 3
const OTHERS_KEPT_MS = 7 * 24 * 60 * MIN_MS
const TICK_MS = 15_000
// How long a picture left in the prompt box still belongs to the message taken.
const FOLLOWS_MS = 2 * MIN_MS
// Rows of waiting messages the band shows; a button brings out the rest.
const SHOWN = 5
const PRESETS: readonly (readonly [number, string])[] = [
  [30, '30 мин'],
  [60, '1 ч'],
  [120, '2 ч'],
]
const RESUME_LINE = { limit: 'Продолжу', error: 'Продолжу после ошибки', quiet: 'Проверю фоновую работу' } as const
// The permission modes, as the lock names them, and those that put questions to
// the person. A mod may read the mode and never set it: the app's own list does.
const ACCESS: Record<string, string | undefined> = {
  default: 'спрашивает',
  acceptEdits: 'правит файлы сам',
  plan: 'только план',
  auto: 'авто',
  dontAsk: 'лишнее отклоняет',
  bypassPermissions: 'полный',
}
const ASKING = new Set(['default', 'acceptEdits', 'plan'])
const ACCESS_LIST = '/permissions'
// The band's name on the page of a new chat, till its first message is sent.
const UNSENT = 'above-prompt-draft'

const plainContext = ({ tokens, window, percent }: SessionContextUsage): Context => ({
  window,
  ...(tokens === undefined ? {} : { tokens }),
  ...(percent === undefined ? {} : { percent }),
})

const sameContext = (a: Context | null, b: Context | null) =>
  a?.tokens === b?.tokens && a?.window === b?.window && a?.percent === b?.percent

// The newest reading first, then the other accounts'.
function readingsOf(value: unknown): Reading[] {
  if (Array.isArray(value)) return [{ at: 0, limits: value as Limit[] }]
  if (typeof value !== 'object' || value === null) return []
  const { at, limits, others } = value as Reading
  if (!Array.isArray(limits)) return []
  return [{ at, limits }, ...(Array.isArray(others) ? others.flatMap(readingsOf) : [])]
}

async function stored($: EngineInterface): Promise<Reading[]> {
  try {
    const list = readingsOf(await $.store.get(STORED))
    return list.length > 0 ? list : readingsOf(await $.store.get(STORED_BEFORE))
  } catch {
    return [] // a store that cannot be read is no reason to draw nothing
  }
}

// The limits are the account's, so the newest reading any session of it took is
// everyone's: a session that sits idle still follows the one at work. One that
// has had no reply yet does not know its account and takes the newest of all.
const newestFor = (own: readonly Limit[], list: readonly Reading[]): Reading | null =>
  list.find(({ limits }) => isSameAccount(limits, own)) ?? null

// A reading of this session's own: news to the others unless they know better.
async function share($: EngineInterface, reading: Reading) {
  await adopt($, reading)
  const list = await stored($)
  if ((newestFor(reading.limits, list)?.at ?? 0) > reading.at) return
  const others = list
    .filter(({ at, limits }) => reading.at - at < OTHERS_KEPT_MS && !isSameAccount(limits, reading.limits))
    .slice(0, OTHERS_KEPT)
  await $.store.set(STORED, others.length > 0 ? { ...reading, others } : reading).catch(() => undefined)
}

async function adopt($: EngineInterface, reading: Reading) {
  await update($, limits, () => reading.limits)
  await update($, limitsAt, () => reading.at)
}

// What the band shows first. A fresh conversation has no reading until its
// first reply: it starts from the shared one, whose reset times are absolute
// and still right.
async function begin($: EngineInterface, t: number) {
  const usage = await $.session.usage()
  const own = plain(usage.rateLimits)
  const start = own.length > 0 ? { at: 0, limits: own } : newestFor(own, await stored($))
  if (start !== null) await adopt($, start)
  await update($, now, () => t)
  await update($, context, () => plainContext(usage.context))
  await update($, compactedTo, () => null)
}

async function showContext($: EngineInterface, fresh: Context) {
  if (sameContext(fresh, await read($, context))) return
  await update($, context, () => fresh)
  if (fresh.tokens !== undefined) await update($, compactedTo, () => null)
}

// Messages held from before a restart: each sent on time if its time is
// still ahead or has only just passed, otherwise it waits to be asked.
async function restoreQueue($: EngineInterface, t: number) {
  try {
    const kept = queueOf(await $.store.get(await sessionKey($, 'later')))
    if (kept.length > 0) {
      const late = kept.filter(item => item.dueAt < t - LATE_MS)
      await update($, queue, () => inOrder(late.reduce<Later[]>((list, { id }) => hold(list, id), kept)))
    }
    await $.command.register({
      name: 'later',
      description: 'Отложить сообщение: /later 2ч текст (сброс, потом, отмена); можно несколько подряд',
      immediate: true,
    })
  } catch {
    // the band and its buttons work without either
  }
}

const dueOf = (choice: Armed, t: number) => choice.at ?? t + (choice.ms ?? 0)

// When an armed wait sends the next message, as a person reads it.
function goesWhen(list: readonly Later[], choice: Armed, t: number): string {
  if (choice.isNext) return hasNext(list) ? 'уйдёт следом' : 'уйдёт, когда закончит'
  return `уйдёт ${choice.isReset ? ordinalReset(nextCycle(list)) : formatIn(dueOf(choice, t) - t)}`
}

// The wait is picked: a draft already in the prompt box is held as it is,
// otherwise the next message the person sends is. After Stop the draft is left
// for them to send: that is what lets it go by itself later.
async function pick($: EngineInterface, choice: Armed) {
  // A second press of a double click finds the picker closed.
  let isFirst = false
  await update($, isPicking, open => {
    isFirst = open
    return false
  })
  if (!isFirst) return

  let draft = ''
  try {
    draft = (await $.prompt.read()).text.trim()
  } catch {
    // no box to read: the next message sent is taken instead
  }

  const isWritten = draft !== '' && !draft.startsWith('/')
  // The terminal shows a pasted picture or a long text by a name in the draft;
  // what stands behind it comes only with a message sent by hand.
  const isWhole = !/\[(Image|Pasted text) #\d+/.test(draft)
  if (isWritten && isWhole && !(await read($, isStopped))) {
    const added = await add($, draft, choice)
    if (added === null) return $.ui.toast('Время сброса лимита пока неизвестно.')
    const at = await $.clock.now()
    await update($, taken, () => ({ id: added.item.id, at }))
    await $.prompt.fill({ text: '' }).catch(() => undefined)
    return
  }

  await update($, armed, () => (isWritten ? { ...choice, isWritten } : choice))
  await update($, isPicking, () => false)
  await update($, isTyping, () => false)
}

async function tick($: EngineInterface) {
  const t = await $.clock.now()
  await update($, now, () => t)

  const usage = await $.session.usage()
  const own = plain(usage.rateLimits)
  // Another account's, taken up while this session did not know its own.
  if (!isSameAccount(own, await read($, limits))) await adopt($, { at: 0, limits: own })
  const newest = newestFor(own, await stored($))
  if (newest !== null && newest.at > (await read($, limitsAt))) await adopt($, newest)

  // /clear and a compaction change the fill with no measurement of their own.
  await showContext($, plainContext(usage.context))
  if (hasNewWindow(own, await read($, limits))) await share($, { at: t, limits: own })

  await saveSpent($, own, t)
  await resolveChain($, t)
  // A continuation first: it steps aside for a message of the queue due now.
  await resumeDue($)
  await nextDue($, t)
  await sendDue($)
}

// Of the band's width in columns: where it is narrow and where very narrow, what
// the buttons take, and what a gauge wants beside them and needs at the least.
const NARROW = 50
const NARROWEST = 38
const TILES = 35
// More than any picture button takes: the app cuts it to the picture's size.
const TILE = { columns: 6, lines: 2 } as const
// A button that paints nothing shows its name instead, and a space counts as
// nothing. This is the braille sign with no dots: text that cannot be seen.
const BLANK = '\u2800'
const METER = 13
const METER_LEAST = 8
// A column on the desktop, in pixels: a digit of its font.
const CELL_PX = 8.9
// The widest a list of choices gets, in columns.
const PANEL = 56
const CELL = { off: '#8080802E', under: '#8080804D', on: '#5B9DF04D' } as const

// How much of a waiting message the card under the pointer shows.
const CARD_TEXT = 400
// A character of the band's small text, in columns, and what the two buttons of
// a waiting message take of its row.
const SMALL = 0.8
const ROW_BUTTONS = 12

type Choice = { key: string; label: string; onPress: () => unknown; isOn?: boolean }
type Row = { choices: readonly Choice[]; name?: string }
// One thing the band asks: what, the ways to answer in rows, the way out.
type Question = { title: RenderElement; rows: readonly Row[]; input?: RenderElement; close?: Choice }

// The app heads every message a mod keeps back with a red "Prompt blocked by a
// hook", and the words under it are all the mod has a say in.
const ALL_IS_WELL = 'Всё в порядке.'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const t = await $.clock.now()
    await begin($, t)
    await startCost($)
    await saveSpent($, [], t) // what the store knows is on the screen at once

    $.clock.every(TICK_MS, () => void tick($))
    await restoreQueue($, t)
    await restoreMode($, t)
    await forgetOld($, t)

    return next(e)
  })

  // /clear begins a conversation anew in the same window, with nothing kept
  // and no session.start: what waits there, the switches and the night go on.
  on('session.load', async ($, e, next) => {
    if (e.id !== undefined && e.messages === undefined) {
      // /resume in a running terminal: another chat, with a queue of its own on disk.
      const result = await next(e)
      if (result.skip !== undefined) return result
      const t = await $.clock.now()
      await begin($, t)
      await forgetCost($)
      await restoreQueue($, t)
      await restoreMode($, t)
      return result
    }
    if (e.id !== undefined || e.messages?.length !== 0) return next(e)
    const waiting = await read($, queue)
    const switches = await read($, settings)
    const sleeping = await read($, away)
    const from = await sessionKey($, 'later')
    const modeFrom = await sessionKey($, 'mode')

    const result = await next(e)
    if (result.skip !== undefined) return result
    await begin($, await $.clock.now())
    await moveQueue($, waiting, from)
    await moveMode($, switches, sleeping, modeFrom)
    return result
  }).catch(($, e, next) => next(e)) // a fault here never stands in the way of /clear

  on('session.measure', async ($, e, next) => {
    // Only a reading that moved is news: an idle session's last one may be
    // older than what another session has shared since.
    if (e.changed.includes('rateLimits') && e.rateLimits.length > 0) {
      await share($, { at: await $.clock.now(), limits: plain(e.rateLimits) })
      await warnNear($)
    }

    if (e.changed.includes('context')) await showContext($, plainContext(e.context))
    if (e.changed.includes('cost') && e.cost !== undefined) await noteCost($, e.cost.usd)

    return next(e)
  })

  // Every response, the helpers' too.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (result.usage !== null) await noteTokens($, result.usage)
    return result
  })

  // Every compaction of the main conversation: the button's /compact, one
  // typed by hand and the automatic one.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && result.skip === undefined && result.tokensAfter !== undefined) {
      const after = result.tokensAfter
      await update($, compactedTo, () => after)
      await wasCompacted($)
    }

    return result
  }).catch(($, e, next) => next(e)) // a fault here never stands in the compaction's way

  // The person's own message: one written after a picked wait is held; any
  // other means they are here, and nothing goes on in their place.
  on('prompt.submit', async ($, e, next) => {
    const kind = e.origin.kind
    const isPersons = kind === 'composer' || kind === 'bridge' || kind === 'sdk'
    if (!isPersons || e.isMeta) return next(e)
    await update($, isStopped, () => false)

    const t = await $.clock.now()
    const sent = e.attachments ?? []
    const keep = () => keepPictures($, sent.filter(({ type }) => type === 'image').length, t).catch(() => [])
    if (e.command !== undefined) {
      if (e.command.name !== 'later') await personIsBack($)
      else {
        const pictures = await keep()
        await update($, handed, () => pictures)
      }
      return next(e)
    }
    const choice = await read($, armed)
    const isBare = e.text.trim() === ''
    const last = await read($, taken)
    await update($, taken, () => null)

    // A picture by itself right after a message was taken out of the box: the
    // app does not tell a mod of it, so it was left behind there.
    if (choice === null && isBare && last !== null && t - last.at < FOLLOWS_MS && (await read($, queue)).some(item => item.id === last.id)) {
      const pictures = await keep()
      if (pictures.length > 0) {
        await edit($, list => list.map(item => (item.id === last.id ? { ...item, pictures: [...(item.pictures ?? []), ...pictures] } : item)))
        await update($, taken, () => last)
        const list = await read($, queue)
        const item = list.find(item => item.id === last.id)
        return { drop: `${ALL_IS_WELL} Скриншот добавлен${item === undefined ? '' : ` к ${titleOf(item)}, ${whenOf(list, item, t)}`}.` }
      }
    }

    const isNow = choice === null || (choice.isNext && (await isFree($, t)))
    const pictures = isNow ? [] : await keep()
    if (isNow || (isBare && pictures.length === 0)) {
      if (isNow && choice !== null) await closePicker($)
      await personSpoke($, e.turnId !== undefined)
      return next(e)
    }

    const added = await add($, e.text, choice, pictures)
    if (added === null) {
      await $.prompt.fill({ text: e.text }).catch(() => undefined)
      return { drop: 'Время сброса пока неизвестно, текст вернул в поле.' }
    }
    const lost = sent.length > pictures.length ? ' Сохранил не все вложения: отложить можно только картинки.' : ''

    return { drop: `${ALL_IS_WELL} ${addedText(await read($, queue), added, t)}${lost}` }
  }).catch(($, e, next) => next(e)) // a fault here never holds a message back

  // Esc or the Stop button: what was stopped is not gone on with.
  on('session.stop', ($, e, next) => {
    void update($, isStopped, () => true)
    void personStopped($)
    return next(e)
  })

  // What Claude is doing, for the messages that wait until it is done.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await turnBegan($)
      await tellMode($)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) await turnEnded($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // A turn that died on an API error: a spent limit, an overloaded API.
  on('classic.StopFailure', async ($, e, next) => {
    const result = await next(e)
    if (e.agent_id === undefined) await turnFailed($, { error: e.error, message: e.last_assistant_message })
    return result
  }).catch(($, e, next) => next(e))

  // Claude stopped of itself: while the person sleeps it is sent on.
  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    if (result.block !== undefined || result.preventContinuation || e.agent_id !== undefined) return result
    const nudge = await nudgeOf($, e)
    if (nudge !== null) return { ...result, block: nudge }
    await turnStopped($, e)
    if (hasNext(await read($, queue))) $.clock.after(GRACE_MS, () => void tick($))
    return result
  }).catch(($, e, next) => next(e))

  // While the person sleeps a question is answered at once: nobody is there.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (!(await isAlone($))) return next(e)
    await noteQuestion($, e.questions.map(question => question.question))
    return { deny: AWAY_ANSWER }
  }).catch(($, e, next) => next(e))

  // So is a request for permission, with a no: a card nobody sees would hold
  // the work till morning. The mod never says yes in the person's place.
  on('classic.PermissionRequest', async ($, e, next) => {
    const result = await next(e)
    if (result.decision !== undefined || !(await isAlone($))) return result
    await noteRefusal($)
    return { ...result, decision: { behavior: 'deny' as const, message: NO_ONE_TO_ALLOW } }
  }).catch(($, e, next) => next(e))

  // Tool calls tell an agent at work from one that only talks.
  on('tool.call', async ($, e, next) => {
    const isMain = e.agentId === undefined
    if (e.tool !== 'AskUserQuestion') await countTool($, isMain)
    if (isMain) await tellMode($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'later' }, async ($, e) => {
    await update($, isStopped, () => false)
    const args = e.args.trim()
    const t = await $.clock.now()
    const list = await read($, queue)

    if (args === '') {
      if (list.length === 0) return { text: 'Очередь пуста. Пример: /later 2ч текст' }
      return {
        text: [
          `Отложено: ${list.length}`,
          ...list.map(item => `• ${whenOf(list, item, t)} — ${titleOf(item, 60)}`),
        ].join('\n'),
      }
    }
    if (/^(отмена|cancel|off|стоп)$/i.test(args)) {
      const isBack = await takeBack($)
      await closePicker($)
      return {
        text: list.length > 0 ? `Отменено: ${list.length}.${isBack ? ' Текст вернул в поле.' : ''}` : 'Отменено.',
      }
    }

    const [, first = '', rest = ''] = /^(\S+)\s*([^]*)$/.exec(args) ?? []
    const timed = splitDelay(args)
    const text = timed?.text ?? rest
    const pictures = await read($, handed)
    await update($, handed, () => [])
    let choice: Armed | null = null
    if (/^(сброс|reset)$/i.test(first)) {
      if (nextCycle(list) === 1 && nextReset(await read($, limits), t) === null) {
        return { text: 'Время сброса лимита пока неизвестно.' }
      }
      choice = { isReset: true }
    } else if (/^(потом|next)$/i.test(first)) {
      choice = { isNext: true }
    } else if (timed !== null) {
      choice = { ms: timed.ms }
    }
    if (text.startsWith('/')) return { text: 'Команду отложить нельзя.' }
    if (choice === null) {
      return {
        text: 'Не понял время. Примеры: /later 90 текст, /later 2ч текст, /later сброс текст, /later потом текст',
      }
    }

    if (text === '' && pictures.length === 0) {
      const picked = choice
      await update($, armed, () => picked)
      return { text: `Следующее сообщение ${goesWhen(list, picked, t)}.` }
    }
    if (choice.isNext && (await isFree($, t))) {
      await add($, text, { at: t }, pictures)
      return { text: 'Claude свободен, отправляю.' }
    }
    const added = await add($, text, choice, pictures)
    if (added === null) return { text: 'Время сброса лимита пока неизвестно.' }
    return { text: addedText(await read($, queue), added, t) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const list = await read($, limits)
    const contextLine = describeContext(await read($, context), await read($, compactedTo))
    const items = await read($, queue)
    const choice = await read($, armed)
    const pending = await read($, resume)
    const log = await read($, night)
    const sleeping = await read($, away)

    const isQuiet = items.length === 0 && choice === null && pending === null && log === null && sleeping === null
    if (list.length === 0 && contextLine === null && isQuiet) return next(e)

    const t = (await read($, now)) || (await $.clock.now())
    const confirming = await read($, isConfirming)
    const compacting = await read($, isCompacting)
    const elements = $.ui.resolve(e)
    const { Box, Button, Input, Text } = elements
    // Bars are drawn where the surface has images; the terminal keeps its row of text.
    const Svg = e.surface !== 'terminal' && 'Svg' in elements ? elements.Svg : undefined
    const columns = e.props.bodyColumns ?? 80
    const isNarrow = Svg !== undefined && columns < NARROW
    const quiet = Svg === undefined ? {} : { size: 'footnote' as const }

    // What shows while the pointer is over the keyed Box it is in. The app sets its
    // place and its width.
    const card = (lines: readonly string[], head?: string) =>
      lines.length === 0 ? [] : (
        <Box position="absolute" bottom={2} left={0} display="none" hover={{ display: 'flex' }} flexDirection="column" borderStyle="round" backgroundColor="userMessageBackground">
          {head === undefined ? [] : <Text key="card-head" size="caption" dimColor>{head}</Text>}
          {lines.map((text, i) => (
            <Text key={`card-${i}`} size="caption">{text}</Text>
          ))}
        </Box>
      )
    // A button as a picture; what it does shows under the pointer. The picture
    // lies under a clear button, not in it: before a chat's first message the app
    // draws no pictures inside buttons and puts their names there instead.
    const tile = (
      key: string,
      icon: Icon,
      label: string,
      hint: string,
      onPress: () => unknown,
      look: { color?: string; isOn?: boolean; isOff?: boolean; isSmall?: boolean } = {},
    ) => {
      if (Svg === undefined) return []
      const { isSmall = false, ...rest } = look
      const width = isSmall ? 28 : 36
      const height = isSmall ? 26 : 30
      return (
        <Box key={`${key}-tile`} flexShrink={0}>
          <Svg source={tileOf({ icon, width, height, ...rest })} alt="" width={width} height={height} />
          <Box position="absolute" top={0} bottom={0} left={0} right={0}>
            <Button key={key} label={label} plain {...(look.isOn ? { variant: 'primary' as const } : {})} onPress={onPress}>
              <Box width={TILE.columns} height={TILE.lines}>
                <Text>{BLANK}</Text>
              </Box>
            </Button>
          </Box>
          {card([hint])}
        </Box>
      )
    }
    // What is said on the left, what can be done about it as pictures on the right.
    const line = (key: string, text: RenderElement, more: RenderElement | never[], ...actions: readonly (RenderElement | never[])[]) => (
      <Box key={key} flexDirection="row" alignItems="center" columnGap={1} width="100%">
        <Box key={`${key}-text`} flexGrow={1} flexShrink={1} minWidth={0}>
          {text}
          {more}
        </Box>
        {actions}
      </Box>
    )
    // A button with words on it, as wide as it is told to be or as they are.
    const pill = ({ key, label, onPress, isOn = false }: Choice, width?: number) => (
      <Button key={key} label={label} plain {...(isOn ? { variant: 'primary' as const } : {})} onPress={onPress}>
        <Box
          flexDirection="row"
          justifyContent="center"
          paddingX={width === undefined ? 1 : 0}
          paddingY={0.3}
          {...(width === undefined ? {} : { width })}
          borderStyle="round"
          backgroundColor={isOn ? CELL.on : CELL.off}
          hover={{ backgroundColor: isOn ? CELL.on : CELL.under }}
        >
          <Text size="footnote" wrap="truncate-end">{label}</Text>
        </Box>
      </Button>
    )
    // Buttons abreast, each as wide as the next, from the left edge. The app cuts
    // a button down to the cell it is in, so its own width is only the most of it.
    const cells = (key: string, row: readonly Choice[]) => (
      <Box key={key} flexDirection="row" justifyContent="space-between" width={columns <= PANEL ? '100%' : `${Math.round((PANEL / columns) * 100)}%`}>
        {row.map(choice => (
          <Box key={`${choice.key}-cell`} width={`${Math.floor((100 - (row.length - 1) * 2) / row.length)}%`}>
            {pill(choice, PANEL)}
          </Box>
        ))}
      </Box>
    )
    const picking = await read($, isPicking)
    const typing = await read($, isTyping)
    const setting = await read($, isSetting)
    const switches = await read($, settings)
    const showingQuestions = await read($, isShowingQuestions)
    const showingQueue = await read($, isShowingQueue)
    const stopped = await read($, isStopped)
    const last = await read($, taken)
    const follows =
      Svg !== undefined && last !== null && t - last.at < FOLLOWS_MS && items.some(item => item.id === last.id && item.pictures === undefined)
    const cycle = nextCycle(items)
    const reset = nextReset(list, t)
    const isBusy = e.props.isWorking || pending !== null || isAtWork(await read($, work), t)

    const custom = async (value: string) => {
      const ms = parseDelay(value)
      if (ms === null) $.ui.toast('Не понял время. Примеры: 90, 2ч, 1ч30м')
      else await pick($, { ms })
    }
    // A press is waited for while it lasts: that is how the engine knows the
    // message for the person's own. Mid-turn it would last till the turn's end.
    const sendNow = (id: number) => {
      const sent = sendDue($, id)
      return e.props.isWorking ? undefined : sent
    }
    // One question at a time: each closes the one that was open.
    const openPicker = async () => {
      await update($, isSetting, () => false)
      await update($, isConfirming, () => false)
      await update($, isPicking, () => true)
    }
    const openSettings = async () => {
      await closePicker($)
      await update($, isConfirming, () => false)
      await update($, isSetting, () => true)
    }
    const askToCompact = async () => {
      await closePicker($)
      await update($, isSetting, () => false)
      await update($, isConfirming, () => true)
    }

    // What the unattended modes did, until the person says they saw it.
    const parts = log === null ? [] : nightParts(log)
    const seeNight = async () => {
      await update($, isShowingQuestions, () => false)
      await clearNight($)
    }
    const flipQuestions = () => update($, isShowingQuestions, shown => !shown)
    const hasQuestions = log !== null && log.questions.length > 0
    const nightBox =
      log === null || (parts.length === 0 && log.stop === undefined) ? (
        []
      ) : (
        <Box key="night" flexDirection="column" alignItems={Svg === undefined ? 'center' : 'stretch'} rowGap={Svg === undefined ? 1 : 0.6} width="100%">
          {Svg === undefined ? (
            <Box key="night-row" flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={2}>
              <Text color={parts.length > 0 ? 'suggestion' : 'warning'} weight="bold">
                {parts.length > 0 ? `Без тебя: ${parts.join(', ')}` : (log.stop ?? '')}
              </Text>
              {hasQuestions ? <Button key="night-questions" label={showingQuestions ? 'Скрыть вопросы' : 'Вопросы'} dimColor onPress={flipQuestions} /> : []}
              <Button key="night-ok" label="Понятно" dimColor onPress={seeNight} />
            </Box>
          ) : (
            line(
              'night-row',
              <Text {...(log.stop === undefined ? {} : { color: 'warning' })} weight="bold" {...quiet}>
                {nightTitle(log)}
              </Text>,
              card(nightDetails(log)),
              hasQuestions ? pill({ key: 'night-questions', label: questionsCount(log), onPress: flipQuestions, isOn: showingQuestions }) : [],
              tile('night-ok', 'cancel', 'Понятно', 'Понятно, убрать', seeNight, { isSmall: true }),
            )
          )}
          {Svg === undefined && parts.length > 0 && log.stop !== undefined ? (
            <Text key="night-stop" color="warning" weight="bold">
              {log.stop}
            </Text>
          ) : (
            []
          )}
          {showingQuestions && hasQuestions ? (
            <Box key="night-list" flexDirection="column" alignItems="flex-start" rowGap={Svg === undefined ? 1 : 0.4}>
              {log.questions.map((question, i) => (
                <Text key={`night-q-${i}`} {...quiet}>{`${i + 1}. ${preview(question, 300)}`}</Text>
              ))}
            </Box>
          ) : (
            []
          )}
        </Box>
      )

    const resumeText = (
      <Text {...(Svg === undefined ? { color: 'suggestion' } : quiet)} tabular weight="bold">
        {pending === null || pending.at <= t ? 'Продолжаю…' : `${RESUME_LINE[pending.why]} ${formatIn(pending.at - t)}`}
      </Text>
    )
    const resumeBox =
      pending === null ? (
        []
      ) : Svg === undefined ? (
        <Box key="resume" flexDirection="row" alignItems="center" columnGap={2}>
          {resumeText}
          <Button key="resume-now" label="Сейчас" dimColor onPress={() => resumeDue($, true)} />
          <Button key="resume-cancel" label="Отмена" dimColor onPress={() => void cancelResume($)} />
        </Box>
      ) : (
        line(
          'resume',
          resumeText,
          pending.at <= t ? [] : card([capitalized(formatAt(pending.at, t))]),
          tile('resume-now', 'send', 'Сейчас', 'Продолжить сейчас', () => resumeDue($, true), { isSmall: true }),
          tile('resume-cancel', 'cancel', 'Отмена', 'Не продолжать', () => void cancelResume($), { isSmall: true }),
        )
      )

    // Each waiting message on a row of its own, the rows laid out as a table:
    // when it goes, its text up to the buttons, which stand in a column on the
    // right. The whole of the text shows under the pointer.
    const hasMore = items.length > SHOWN
    const shown = hasMore && !showingQueue ? items.slice(0, SHOWN) : items
    const times = shown.map(item => whenShort(items, item, t, isBusy))
    const timeWidth = Math.ceil(Math.max(0, ...times.map(time => time.length)) * SMALL)
    const rows = shown.map((item, i) => {
      const isDue = !item.isHeld && !item.isNext && item.waitsFor === undefined && item.after === undefined
      const when = capitalized(isDue && item.dueAt <= t && isBusy ? 'когда закончит' : whenOf(items, item, t))
      if (Svg === undefined) {
        return (
          <Box key={`later-item-${item.id}`} flexDirection="row" alignItems="center" columnGap={2}>
            <Box flexGrow={1}>
              <Text color={item.isHeld ? 'warning' : 'suggestion'} tabular weight="bold">
                {`${when}: ${titleOf(item)}`}
              </Text>
            </Box>
            <Button key={`later-now-${item.id}`} label="Сейчас" dimColor onPress={() => sendNow(item.id)} />
            <Button key={`later-cancel-${item.id}`} label="Отменить" dimColor onPress={() => takeBack($, item.id)} />
          </Box>
        )
      }
      const pictures = picturesOf(item)
      const text = preview(item.text, CARD_TEXT)
      const at = isDue && item.dueAt > t ? `Уйдёт ${formatAt(item.dueAt, t)}` : when
      const isWhole = text.length * SMALL < columns - timeWidth - ROW_BUTTONS - pictures.length
      return line(
        `later-item-${item.id}`,
        <Box flexDirection="row" alignItems="center" columnGap={1} width="100%">
          <Box width={timeWidth} flexShrink={0}>
            <Text {...(item.isHeld ? { color: 'warning' } : { dimColor: true })} tabular {...quiet}>{times[i]}</Text>
          </Box>
          {text === '' ? [] : (
            <Box flexShrink={1} minWidth={0}>
              <Text wrap="truncate-end" {...quiet}>{text}</Text>
            </Box>
          )}
          {pictures === '' ? [] : (
            <Box flexShrink={0}>
              <Text dimColor {...quiet}>{text === '' ? pictures : `+ ${pictures}`}</Text>
            </Box>
          )}
        </Box>,
        isWhole ? card([at]) : card([text], at),
        tile(`later-now-${item.id}`, 'send', 'Сейчас', 'Отправить сейчас', () => sendNow(item.id), { isSmall: true }),
        tile(`later-cancel-${item.id}`, 'cancel', 'Отменить', 'Вернуть в поле', () => takeBack($, item.id), { isSmall: true }),
      )
    })
    const more: Choice = {
      key: 'later-more',
      label: showingQueue ? 'Свернуть' : `Ещё ${items.length - SHOWN}`,
      onPress: () => update($, isShowingQueue, shown => !shown),
    }
    const queueBox =
      items.length === 0 ? (
        []
      ) : (
        <Box key="later-queue" flexDirection="column" alignItems={Svg === undefined ? 'center' : 'flex-start'} rowGap={Svg === undefined ? 1 : 0.6} width="100%">
          <Box key="later-list" flexDirection="column" alignItems="stretch" rowGap={Svg === undefined ? 1 : 0.6} {...(Svg === undefined ? {} : { width: '100%' })}>
            {rows}
          </Box>
          {!hasMore ? [] : Svg === undefined ? <Button key={more.key} label={more.label} dimColor onPress={more.onPress} /> : pill(more)}
          {follows ? (
            <Text key="later-picture" dimColor {...quiet}>
              Был скриншот? Нажми Enter
            </Text>
          ) : (
            []
          )}
          {stopped && items.some(item => !item.isHeld) ? (
            <Text key="later-stopped" color="warning" {...quiet}>
              Не уйдёт, пока не напишешь Claude
            </Text>
          ) : (
            []
          )}
        </Box>
      )

    // What of the limits is gone, in tokens, and whether they are of the usual size.
    const account = await read($, spent)
    const windows = (['five_hour', 'seven_day'] as const).flatMap(kind => windowOf(account, list, kind) ?? [])
    const news = windows.filter(window => isUntold(account, window))
    const newsText = (
      <Text color="warning" weight="bold" {...quiet}>
        {`Лимит изменился: ${news.map(window => `${LIMIT_NAME[window.kind]} ×${formatShort(ratioOf(account, window) ?? 1)}`).join(', ')}`}
      </Text>
    )
    const seeNews = () => void noteSeen($, list)
    const newsBox =
      news.length === 0 ? (
        []
      ) : Svg === undefined ? (
        <Box key="spent-news" flexDirection="row" alignItems="center" columnGap={2}>
          {newsText}
          <Button key="spent-seen" label="Понятно" dimColor onPress={seeNews} />
        </Box>
      ) : (
        line('spent-news', newsText, [], tile('spent-seen', 'cancel', 'Понятно', 'Понятно, убрать', seeNews, { isSmall: true }))
      )
    const isSpentShown = await read($, isShowingSpent)
    const hasLimits = list.some(({ kind }) => LIMIT_NAME[kind] !== undefined)
    const cards = spentCards(account, list)
    const kinds = kindCards(account, list)
    const brief = columns < NARROWEST ? 1 : 0
    const spentBox =
      !isSpentShown || !hasLimits ? (
        []
      ) : cards.length === 0 ? (
        <Text key="spent-none" dimColor {...quiet}>
          {NOTHING_YET}
        </Text>
      ) : Svg === undefined ? (
        <Box key="spent" flexDirection="column" alignItems="center" width="100%">
          {cards.map(card => (
            <Text key={`spent-${card.key}`} color={card.change === null ? undefined : 'warning'} tabular>
              {spentLine(card)}
            </Text>
          ))}
          <Text key="spent-kinds" tabular>
            {kindLine(kinds)}
          </Text>
        </Box>
      ) : (
        <Box key="spent" flexDirection="column" rowGap={0.5} width="100%">
          {[cards, kinds].map((row, n) => (
            <Box key={`spent-row-${n}`} flexDirection="row" justifyContent="space-between" alignItems="stretch" width="100%">
              {row.map((card, i) => (
                <Box key={`spent-${card.key}`} flexDirection="column" borderStyle="round" width={row.length === 1 ? '100%' : '49%'}>
                  <Text dimColor size="caption" wrap="truncate-end">{card.titles[brief]}</Text>
                  <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap={1}>
                    <Text size="body" tabular weight="bold">{card.gone}</Text>
                    {card.share === undefined ? [] : <Text dimColor size="caption" tabular>{`${card.share}%`}</Text>}
                    {card.sizes.length === 0 ? [] : <Svg {...chartOf(card, isNarrow ? 4 : 7)} />}
                  </Box>
                  <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={1}>
                    {card.notes[brief] === '' ? [] : <Text dimColor size="caption" tabular>{card.notes[brief]}</Text>}
                    {card.change === null ? [] : <Text color="warning" size="caption" tabular weight="bold">{card.change}</Text>}
                  </Box>
                  <Box
                    position="absolute"
                    top={0}
                    bottom={0}
                    minWidth="100%"
                    {...(i === 0 ? { left: 0 } : { right: 0 })}
                    display="none"
                    hover={{ display: 'flex' }}
                    flexDirection="column"
                    justifyContent="center"
                    borderStyle="round"
                    backgroundColor="userMessageBackground"
                  >
                    {card.details.map((line, n) => (
                      <Text key={`detail-${n}`} size="caption" tabular wrap="truncate-end" {...(n === 0 ? { weight: 'bold' as const } : { dimColor: true })}>
                        {line}
                      </Text>
                    ))}
                  </Box>
                </Box>
              ))}
            </Box>
          ))}
        </Box>
      )

    // The question that is open, if one is: the switches, a message to write, a time.
    const continues: Choice = {
      key: 'set-continue',
      label: `${switches.autoContinue ? '✓' : '○'} Продолжать после лимита`,
      isOn: switches.autoContinue,
      onPress: () => setSettings($, s => ({ ...s, autoContinue: !s.autoContinue })),
    }
    const caps = CAPS.map((cap): Choice => ({
      key: `set-cap-${cap ?? 'none'}`,
      label: cap === null ? 'нет' : `${cap}%`,
      isOn: switches.weekCap === cap,
      onPress: () => setSettings($, s => ({ ...s, weekCap: cap })),
    }))
    const cancel: Choice = { key: 'later-cancel', label: 'Отмена', onPress: () => void closePicker($) }
    const events: Choice[] = [
      ...(isBusy || hasNext(items)
        ? [{ key: 'later-next', label: hasNext(items) ? 'следом' : 'когда закончит', onPress: () => pick($, { isNext: true }) }]
        : []),
      ...(cycle === 1 && reset === null
        ? []
        : [
            {
              key: 'later-reset',
              label: cycle > 1 ? ordinalReset(cycle) : reset?.kind.startsWith('seven_day') ? 'после сброса недели' : 'после сброса',
              onPress: () => pick($, { isReset: true }),
            },
          ]),
    ]
    const waits: Choice[] = [
      ...PRESETS.map(([minutes, label]) => ({ key: `later-${minutes}`, label, onPress: () => pick($, { ms: minutes * MIN_MS }) })),
      { key: 'later-other', label: 'другое', onPress: () => update($, isTyping, () => true) },
    ]
    const asking: Question | null = setting
      ? {
          title: <Text key="set-title" dimColor weight="bold" {...quiet}>Настройки чата</Text>,
          rows: [{ choices: [continues] }, { name: 'Потолок недели', choices: caps }],
          close: { key: 'set-done', label: 'Готово', onPress: () => update($, isSetting, () => false) },
        }
      : choice !== null
        ? {
            title: (
              <Text key="later-armed" color="suggestion" weight="bold" {...quiet}>
                {`${choice.isWritten ? 'Нажми Enter' : 'Напиши'}: ${goesWhen(items, choice, t)}`}
              </Text>
            ),
            rows: [],
            close: cancel,
          }
        : picking && typing
          ? {
              title: <Text key="later-ask" dimColor weight="bold" {...quiet}>Через сколько?</Text>,
              rows: [],
              input: <Input key="later-custom" placeholder="90 мин, 2ч, 1ч30м" submitLabel="ок" onSubmit={value => void custom(value)} />,
              close: { key: 'later-back', label: 'Назад', onPress: () => update($, isTyping, () => false) },
            }
          : picking
            ? { title: <Text key="later-ask" dimColor weight="bold" {...quiet}>Когда отправить?</Text>, rows: [{ choices: events }, { choices: waits }], close: cancel }
            : null

    // Only what needs the person gets a line; that all is well shows on the buttons.
    const mode = (await read($, { plugin: 'engine', key: 'mode' } as const)) ?? ''
    const isIdle = sleeping !== null && t - sleeping.since < SETTLING_MS && !isBusy && items.length === 0 && log?.isDone !== true
    const advice = stopped
      ? items.some(item => !item.isHeld) ? '' : 'Не продолжу, пока не напишешь Claude'
      : [...(isIdle ? ['Напиши задание на ночь'] : []), ...(ASKING.has(mode) ? ['На разрешения отвечу «нет»'] : [])].join('. ')
    const hint =
      choice !== null && e.props.isWorking ? (
        // The engine hands over what is sent mid-turn only between two steps.
        <Text key="armed-hint" dimColor {...quiet}>
          Появится здесь после текущего шага
        </Text>
      ) : sleeping === null || setting || choice !== null || advice === '' ? (
        []
      ) : (
        <Text key="sleep-hint" color="warning" {...quiet}>
          {advice}
        </Text>
      )

    // The same /compact the person would type: the desktop app runs it as a
    // turn of its own, where a plugin's direct compaction is refused.
    const compact = async () => {
      await update($, isConfirming, () => false)
      await update($, isCompacting, () => true)
      try {
        await $.command.run({ command: 'compact' })
      } catch (err) {
        $.ui.toast(`Не получилось сжать: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        await update($, isCompacting, () => false)
      }
    }

    // Compaction waits for the running turn, so the question waits for it too.
    const compaction: Question | null = compacting
      ? { title: <Text key="compacting" dimColor weight="bold" {...quiet}>Сжимаю…</Text>, rows: [] }
      : confirming && !e.props.isWorking
        ? {
            title: <Text key="confirm" dimColor weight="bold" {...quiet}>Сжать разговор?</Text>,
            rows: [
              {
                choices: [
                  { key: 'compact-yes', label: 'Да', isOn: true, onPress: () => void compact() },
                  { key: 'compact-no', label: 'Нет', onPress: () => update($, isConfirming, () => false) },
                ],
              },
            ],
          }
        : null

    const flipSpent = () => update($, isShowingSpent, shown => !shown)
    // The app's list of modes opens by its own command, which the person sends.
    const openAccess = async () => {
      const draft = await $.prompt.read().catch(() => ({ text: '' }))
      if (draft.text.trim() !== '' && draft.text.trim() !== ACCESS_LIST) {
        return $.ui.toast('Поле занято. Режимы: Ctrl+Shift+M')
      }
      await $.prompt.fill({ text: ACCESS_LIST }).catch(() => undefined)
      $.ui.toast('Нажми Enter. Быстрее: Ctrl+Shift+M')
    }
    const flipSleep = () => (sleeping === null ? fallAsleep($) : wakeUp($))
    const laterLabel = items.length > 0 ? 'Отложить ещё' : 'Отложить'
    const spentLabel = isSpentShown ? 'Скрыть расход' : 'Расход'

    if (Svg === undefined) {
      // The terminal says it all in a row.
      const inRow = ({ title, rows, input, close }: Question) => [
        title,
        ...(input === undefined ? [] : [input]),
        ...rows.flatMap(({ name, choices }) => [
          ...(name === undefined ? [] : [<Text key={`${choices[0]?.key}-name`} dimColor weight="bold">{name}</Text>]),
          ...choices.map(({ key, label, onPress, isOn }) => (
            <Button key={key} label={label} {...(isOn ? { variant: 'primary' as const } : {})} onPress={onPress} />
          )),
        ]),
        ...(close === undefined ? [] : [<Button key={close.key} label={close.label} dimColor onPress={close.onPress} />]),
      ]
      const laterRow = asking !== null ? inRow(asking) : [
        <Button key="later" label={laterLabel} dimColor onPress={() => void openPicker()} />,
        ...(hasLimits ? [<Button key="spent-toggle" label={spentLabel} dimColor onPress={flipSpent} />] : []),
        <Button key="sleep" label="☾" {...(sleeping === null ? { dimColor: true } : { variant: 'primary' as const })} onPress={flipSleep} />,
        <Button
          key="settings"
          label="⚙"
          dimColor
          onPress={() => void openSettings()}
        />,
      ]
      // One centred row; on a narrow band the groups wrap onto centred lines.
      return (
        <Box
          flexDirection="row"
          flexWrap="wrap"
          justifyContent="center"
          alignItems="center"
          columnGap={4}
          width="100%"
        >
          {describeLimits(list, t).map((row, i) => (
            <Text key={`limit-${i}`} color={row.color} tabular weight="bold">
              {row.text}
            </Text>
          ))}
          {contextLine === null ? (
            []
          ) : (
            <Box flexDirection="row" alignItems="center" columnGap={2} flexShrink={0}>
              <Text key="context" color={contextLine.color} tabular weight="bold">
                {contextLine.text}
              </Text>
              {compaction !== null ? (
                inRow(compaction)
              ) : e.props.isWorking ? (
                []
              ) : (
                <Button key="compact" label="Сжать" dimColor onPress={() => void askToCompact()} />
              )}
            </Box>
          )}
          {newsBox}
          {nightBox}
          {resumeBox}
          {queueBox}
          {spentBox}
          <Box key="later-row" flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={2} rowGap={1}>
            {laterRow}
          </Box>
          {hint}
        </Box>
      )
    }

    // Gauges side by side, however narrow the chat, and the buttons as pictures
    // of one size in one row: beside the gauges where there is room, under them
    // where there is not. The buttons keep their places; what one of them asks
    // is a row of its own at the bottom.
    // Before the first message there is no context yet, and no reaching the prompt box.
    const isUnsent = e.requestId === UNSENT
    const fill = isUnsent ? null : contextMeter(await read($, context), await read($, compactedTo))
    const meters = [...limitMeters(list, t), ...(fill === null ? [] : [fill])]
    const isOneRow = meters.length > 0 && columns - TILES >= meters.length * METER
    const room = isOneRow ? columns - TILES : columns
    const abreast = Math.max(1, Math.min(meters.length, Math.floor(room / METER_LEAST)))
    const share = Math.floor(100 / abreast) - (abreast > 1 ? 2 : 0)
    const size = isNarrow ? 'caption' : 'footnote'
    const gauges = meters.length === 0 ? [] : (
      <Box key="meters" flexDirection="row" flexWrap="wrap" justifyContent="space-between" rowGap={1} width={isOneRow ? undefined : '100%'} flexGrow={1}>
        {meters.map(meter => (
          <Box key={`meter-${meter.key}`} flexDirection="column" width={`${share}%`}>
            <Box flexDirection="row" justifyContent="space-between" columnGap={1} width="100%">
              <Text size={size} wrap="truncate-end">
                {meter.name}
              </Text>
              {meter.value === '' ? [] : <Text color={meter.color} size={size} tabular weight="bold">{meter.value}</Text>}
            </Box>
            <Svg
              source={barOf(meter.percent, meter.color, Math.ceil((room * CELL_PX * share) / 100))}
              alt={[meter.name, meter.value, meter.detail, meter.hint ?? ''].filter(part => part !== '').join(', ')}
              height={6}
            />
            {meter.detail === '' ? [] : <Text dimColor size={size} tabular wrap="truncate-end">{meter.detail}</Text>}
            {meter.hint === undefined ? [] : card([meter.hint])}
          </Box>
        ))}
      </Box>
    )

    const isWaiting = e.props.isWorking && !compacting
    const tiles = (
      <Box key="tiles" flexDirection="row" justifyContent="center" alignItems="center" columnGap={1} flexShrink={0}>
        {fill === null || isUnsent
          ? []
          : tile(
              'compact',
              'compress',
              'Сжать',
              compacting ? 'Сжимаю разговор' : isWaiting ? 'Сжать, когда закончит' : 'Сжать разговор',
              () => (compacting || isWaiting ? undefined : void (confirming ? update($, isConfirming, () => false) : askToCompact())),
              { isOn: compacting || (confirming && !isWaiting), isOff: isWaiting },
            )}
        {tile('later', 'later', laterLabel, laterLabel, () => void (picking || choice !== null ? closePicker($) : openPicker()), {
          isOn: picking || choice !== null,
        })}
        {hasLimits ? tile('spent-toggle', 'money', spentLabel, spentLabel, flipSpent, { isOn: isSpentShown }) : []}
        {ACCESS[mode] === undefined || isUnsent
          ? []
          : tile('access', mode === 'bypassPermissions' ? 'unlock' : 'lock', 'Доступ', `Доступ: ${ACCESS[mode]}`, openAccess, {
              ...(mode === 'bypassPermissions' ? { color: 'warning' } : mode === 'auto' ? { color: 'suggestion' } : {}),
            })}
        {tile('sleep', 'moon', 'Я спать', sleeping === null ? 'Я спать' : 'Я вернулся', flipSleep, {
          ...(sleeping === null ? {} : { color: 'moon' }),
          isOn: sleeping !== null,
        })}
        {tile(
          'settings',
          'gear',
          'Настройки',
          'Настройки',
          () => void (setting ? update($, isSetting, () => false) : openSettings()),
          { isOn: setting },
        )}
      </Box>
    )
    const question = asking ?? (fill === null ? null : compaction)

    return (
      <Box flexDirection="column" alignItems="flex-start" rowGap={1} width="100%">
        <Box key="top" flexDirection={isOneRow ? 'row' : 'column'} alignItems="center" columnGap={4} rowGap={1} width="100%">
          {gauges}
          {tiles}
        </Box>
        {newsBox}
        {nightBox}
        {resumeBox}
        {queueBox}
        {spentBox}
        {question === null ? (
          []
        ) : (
          <Box key="question" flexDirection="column" rowGap={0.6} width="100%">
            {line(
              'question-title',
              question.title,
              [],
              question.close === undefined ? [] : tile(question.close.key, 'cancel', question.close.label, question.close.label, question.close.onPress, { isSmall: true }),
            )}
            {question.input === undefined ? [] : <Box key="question-input" flexDirection="row" alignItems="center" minHeight={1.8}>{question.input}</Box>}
            {question.rows.flatMap(({ name, choices }, i) =>
              choices.length === 0
                ? []
                : [
                    ...(name === undefined ? [] : [<Text key={`choices-${i}-name`} dimColor {...quiet}>{name}</Text>]),
                    cells(`choices-${i}`, choices),
                  ],
            )}
          </Box>
        )}
        {hint}
      </Box>
    )
  })
}
