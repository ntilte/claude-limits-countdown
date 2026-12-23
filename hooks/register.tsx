import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage } from 'claude-code'

import type { Armed, Context, Later, Limit, Reading } from '../types'
import {
  BAR_WIDTH,
  barOf,
  contextMeter,
  describeContext,
  describeLimits,
  formatIn,
  formatLeft,
  limitMeters,
  parseDelay,
  plural,
  preview,
} from './format'
import { nextReset, plain } from './limits'
import {
  CAPS,
  cancelResume,
  clearNight,
  countTool,
  fallAsleep,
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
  turnBegan,
  turnEnded,
  turnFailed,
  turnStopped,
  wakeUp,
  warnNear,
  wasCompacted,
} from './night'
import { AWAY_ANSWER, NO_ONE_TO_ALLOW } from './notes'
import {
  add,
  addedText,
  closePicker,
  edit,
  GRACE_MS,
  hasNext,
  isAtWork,
  isFree,
  moveQueue,
  nextCycle,
  nextDue,
  ordinalReset,
  queueOf,
  resolveChain,
  sendDue,
  whenOf,
  without,
} from './queue'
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
const isPicking = atom({ plugin: 'limits-countdown', key: 'isPicking' } as const, false)
const isTyping = atom({ plugin: 'limits-countdown', key: 'isTyping' } as const, false)
const isStopped = atom({ plugin: 'limits-countdown', key: 'isStopped' } as const, false)
const settings = atom({ plugin: 'limits-countdown', key: 'settings' } as const, NO_SETTINGS)
const isSetting = atom({ plugin: 'limits-countdown', key: 'isSetting' } as const, false)
const away = atom({ plugin: 'limits-countdown', key: 'away' } as const, null)
const work = atom({ plugin: 'limits-countdown', key: 'work' } as const, NO_WORK)
const resume = atom({ plugin: 'limits-countdown', key: 'resume' } as const, null)
const night = atom({ plugin: 'limits-countdown', key: 'night' } as const, null)
const isShowingQuestions = atom({ plugin: 'limits-countdown', key: 'isShowingQuestions' } as const, false)

const STORED = 'reading'
const STORED_BEFORE = 'limits' // 0.5.0 kept the bare list, with no time
const TICK_MS = 15_000
// Rows of waiting messages the band shows; /later lists them all.
const SHOWN = 5
const PRESETS: readonly (readonly [number, string])[] = [
  [30, '30 мин'],
  [60, '1 ч'],
  [120, '2 ч'],
]
// The permission modes that put questions to the person.
const ASKING = new Set(['default', 'acceptEdits', 'plan'])

const plainContext = ({ tokens, window, percent }: SessionContextUsage): Context => ({
  window,
  ...(tokens === undefined ? {} : { tokens }),
  ...(percent === undefined ? {} : { percent }),
})

const sameContext = (a: Context | null, b: Context | null) =>
  a?.tokens === b?.tokens && a?.window === b?.window && a?.percent === b?.percent

function readingOf(value: unknown): Reading | null {
  if (Array.isArray(value)) return { at: 0, limits: value as Limit[] }
  if (typeof value === 'object' && value !== null && Array.isArray((value as Reading).limits)) {
    return value as Reading
  }
  return null
}

// The limits are the account's, so the newest reading any session took is
// everyone's: a session that sits idle still follows the one at work.
async function shared($: EngineInterface): Promise<Reading | null> {
  return readingOf(await $.store.get(STORED)) ?? readingOf(await $.store.get(STORED_BEFORE))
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
  const kept = await shared($)
  const start = usage.rateLimits.length > 0 ? { at: 0, limits: plain(usage.rateLimits) } : kept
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
      await update($, queue, () => kept.map(item => (item.dueAt < t - LATE_MS ? { ...item, isHeld: true } : item)))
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
  if (choice.isNext) return hasNext(list) ? 'уйдёт следом' : 'уйдёт, когда Claude закончит'
  return `уйдёт ${choice.isReset ? ordinalReset(nextCycle(list)) : formatIn(dueOf(choice, t) - t)}`
}

// The wait is picked: a draft already in the prompt box is held as it is,
// otherwise the next message the person sends is. After Stop the draft is left
// for them to send: that is what lets it go by itself later.
async function pick($: EngineInterface, choice: Armed) {
  let draft = ''
  try {
    draft = (await $.prompt.read()).text.trim()
  } catch {
    // no box to read: the next message sent is taken instead
  }

  const isWritten = draft !== '' && !draft.startsWith('/')
  if (isWritten && !(await read($, isStopped))) {
    const added = await add($, draft, choice)
    if (added === null) $.ui.toast('Время сброса лимита пока неизвестно.')
    else await $.prompt.fill({ text: '' }).catch(() => undefined)
    return
  }

  await update($, armed, () => (isWritten ? { ...choice, isWritten } : choice))
  await update($, isPicking, () => false)
  await update($, isTyping, () => false)
}

async function tick($: EngineInterface) {
  const t = await $.clock.now()
  await update($, now, () => t)

  const newest = await shared($)
  if (newest !== null && newest.at > (await read($, limitsAt))) await adopt($, newest)

  // /clear and a compaction change the fill with no measurement of their own.
  await showContext($, plainContext((await $.session.usage()).context))

  await resolveChain($, t)
  // A continuation first: it steps aside for a message of the queue due now.
  await resumeDue($)
  await nextDue($, t)
  await sendDue($)
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const t = await $.clock.now()
    await begin($, t)

    $.clock.every(TICK_MS, () => void tick($))
    await restoreQueue($, t)
    await restoreMode($, t)

    return next(e)
  })

  // /clear begins a conversation anew in the same window, with nothing kept
  // and no session.start: what waits there, the switches and the night go on.
  on('session.load', async ($, e, next) => {
    if (e.id !== undefined || e.messages?.length !== 0) return next(e)
    const waiting = await read($, queue)
    const switches = await read($, settings)
    const sleeping = await read($, away)
    const from = await sessionKey($, 'later')

    const result = await next(e)
    if (result.skip !== undefined) return result
    await begin($, await $.clock.now())
    await moveQueue($, waiting, from)
    await moveMode($, switches, sleeping)
    return result
  }).catch(($, e, next) => next(e)) // a fault here never stands in the way of /clear

  on('session.measure', async ($, e, next) => {
    // Only a reading that moved is news: an idle session's last one may be
    // older than what another session has shared since.
    if (e.changed.includes('rateLimits') && e.rateLimits.length > 0) {
      const reading = { at: await $.clock.now(), limits: plain(e.rateLimits) }
      await adopt($, reading)
      const kept = await shared($)
      if (kept === null || kept.at <= reading.at) await $.store.set(STORED, reading)
      await warnNear($)
    }

    if (e.changed.includes('context')) await showContext($, plainContext(e.context))

    return next(e)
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

    if (e.command !== undefined) {
      if (e.command.name !== 'later') await personIsBack($)
      return next(e)
    }
    const choice = await read($, armed)
    const t = await $.clock.now()
    const isPicture = e.text.trim() === '' // nothing in it to hold
    if (choice === null || isPicture || (choice.isNext && (await isFree($, t)))) {
      if (choice !== null && !isPicture) await closePicker($)
      await personSpoke($)
      return next(e)
    }

    const added = await add($, e.text, choice)
    if (added === null) {
      await $.prompt.fill({ text: e.text }).catch(() => undefined)
      return { drop: 'Время сброса лимита пока неизвестно: сообщение вернул в поле ввода.' }
    }
    const lost = e.attachments !== undefined && e.attachments.length > 0 ? ' Вложения не сохраняются, уйдёт только текст.' : ''

    return { drop: `${addedText(await read($, queue), added, t)}${lost}` }
  }).catch(($, e, next) => next(e)) // a fault here never holds a message back

  // Esc or the Stop button: what was stopped is not gone on with.
  on('session.stop', ($, e, next) => {
    void update($, isStopped, () => true)
    void personStopped($)
    return next(e)
  })

  // What Claude is doing, for the messages that wait until it is done.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await turnBegan($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) await turnEnded($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // A turn that died on an API error: a spent limit, an overloaded API.
  on('classic.StopFailure', async ($, e, next) => {
    const result = await next(e)
    if (e.agent_id === undefined) await turnFailed($, e.error)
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
    if ((await read($, away)) === null) return next(e)
    await noteQuestion($, e.questions.map(question => question.question))
    return { deny: AWAY_ANSWER }
  }).catch(($, e, next) => next(e))

  // So is a request for permission, with a no: a card nobody sees would hold
  // the work till morning. The mod never says yes in the person's place.
  on('classic.PermissionRequest', async ($, e, next) => {
    const result = await next(e)
    if (result.decision !== undefined || (await read($, away)) === null) return result
    await noteRefusal($)
    return { ...result, decision: { behavior: 'deny' as const, message: NO_ONE_TO_ALLOW } }
  }).catch(($, e, next) => next(e))

  // Tool calls tell an agent at work from one that only talks.
  on('tool.call', async ($, e, next) => {
    if (e.tool !== 'AskUserQuestion') await countTool($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'later' }, async ($, e) => {
    await update($, isStopped, () => false)
    const args = e.args.trim()
    const t = await $.clock.now()
    const list = await read($, queue)

    if (args === '') {
      if (list.length === 0) return { text: 'Отложенных сообщений нет. Пример: /later 2ч текст сообщения' }
      return {
        text: [
          `Отложено сообщений: ${list.length}`,
          ...list.map(item => `• ${whenOf(list, item, t)} — «${preview(item.text, 60)}»`),
        ].join('\n'),
      }
    }
    if (/^(отмена|cancel|off|стоп)$/i.test(args)) {
      await edit($, () => [])
      await closePicker($)
      return {
        text: list.length > 0 ? `Отложенные сообщения отменены: ${list.length}.` : 'Отложенная отправка отменена.',
      }
    }

    const [first = '', ...rest] = args.split(/\s+/)
    const text = rest.join(' ')
    let choice: Armed | null = null
    if (/^(сброс|reset)$/i.test(first)) {
      if (nextCycle(list) === 1 && nextReset(await read($, limits), t) === null) {
        return { text: 'Время сброса лимита пока неизвестно.' }
      }
      choice = { isReset: true }
    } else if (/^(потом|next)$/i.test(first)) {
      choice = { isNext: true }
    } else {
      const ms = parseDelay(first)
      if (ms !== null) choice = { ms }
    }
    if (choice === null) {
      return {
        text: 'Не понял время. Примеры: /later 90 текст, /later 2ч текст, /later сброс текст, /later потом текст (когда Claude закончит)',
      }
    }

    if (text === '') {
      const picked = choice
      await update($, armed, () => picked)
      return { text: `Следующее сообщение ${goesWhen(list, picked, t)}.` }
    }
    if (choice.isNext && (await isFree($, t))) {
      await add($, text, { at: t })
      return { text: 'Claude сейчас свободен, отправляю.' }
    }
    const added = await add($, text, choice)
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
    const picking = await read($, isPicking)
    const typing = await read($, isTyping)
    const setting = await read($, isSetting)
    const switches = await read($, settings)
    const showingQuestions = await read($, isShowingQuestions)
    const stopped = await read($, isStopped)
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
    const openPicker = async () => {
      await update($, isSetting, () => false)
      await update($, isPicking, () => true)
    }
    const openSettings = async () => {
      await closePicker($)
      await update($, isSetting, () => true)
    }

    // What the unattended modes did, until the person says they saw it.
    const nightParts =
      log === null
        ? []
        : [
            ...(log.resumes > 0 ? [plural(log.resumes, 'продолжение', 'продолжения', 'продолжений')] : []),
            ...(log.nudges > 0 ? [plural(log.nudges, 'подталкивание', 'подталкивания', 'подталкиваний')] : []),
            ...(log.sent > 0 ? [`${plural(log.sent, 'задание', 'задания', 'заданий')} из очереди`] : []),
            ...(log.refusals > 0 ? [`${plural(log.refusals, 'отказ', 'отказа', 'отказов')} на запрос разрешения`] : []),
            ...(log.questions.length > 0 ? [`${plural(log.questions.length, 'вопрос', 'вопроса', 'вопросов')} на потом`] : []),
            ...(log.isDone ? ['Claude написал ГОТОВО'] : []),
          ]
    const nightBox =
      log === null || (nightParts.length === 0 && log.stop === undefined) ? (
        []
      ) : (
        <Box key="night" flexDirection="column" alignItems="center" rowGap={1} width="100%">
          <Box key="night-row" flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={2} rowGap={1}>
            <Text color={nightParts.length > 0 ? 'suggestion' : 'warning'} weight="bold">
              {nightParts.length > 0 ? `Пока тебя не было: ${nightParts.join(', ')}` : (log.stop ?? '')}
            </Text>
            {log.questions.length > 0 ? (
              <Button
                key="night-questions"
                label={showingQuestions ? 'Скрыть вопросы' : 'Вопросы'}
                dimColor
                onPress={() => update($, isShowingQuestions, shown => !shown)}
              />
            ) : (
              []
            )}
            <Button
              key="night-ok"
              label="Понятно"
              dimColor
              onPress={async () => {
                await update($, isShowingQuestions, () => false)
                await clearNight($)
              }}
            />
          </Box>
          {nightParts.length > 0 && log.stop !== undefined ? (
            <Text key="night-stop" color="warning" weight="bold">
              {log.stop}
            </Text>
          ) : (
            []
          )}
          {showingQuestions && log.questions.length > 0 ? (
            <Box key="night-list" flexDirection="column" alignItems="flex-start" rowGap={1}>
              {log.questions.map((question, i) => (
                <Text key={`night-q-${i}`}>{`${i + 1}. ${preview(question, 300)}`}</Text>
              ))}
            </Box>
          ) : (
            []
          )}
        </Box>
      )

    const resumeBox =
      pending === null ? (
        []
      ) : (
        <Box key="resume" flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={2} rowGap={1}>
          <Text color="suggestion" tabular weight="bold">
            {pending.at <= t
              ? 'Продолжаю…'
              : `${pending.why === 'limit' ? 'Продолжу после сброса' : 'Продолжу после ошибки'} ${formatIn(pending.at - t)}`}
          </Text>
          <Button key="resume-now" label="Сейчас" dimColor onPress={() => resumeDue($, true)} />
          <Button key="resume-cancel" label="Отмена" dimColor onPress={() => void cancelResume($)} />
        </Box>
      )

    // Each waiting message on a row of its own, the rows laid out as a table:
    // the texts from one left edge, the buttons in a column on the right. A
    // button stands taller than a line of text, so the rows keep a line
    // between them.
    const rows = items.slice(0, SHOWN).map(item => {
      const when = whenOf(items, item, t)
      const line =
        item.isHeld || item.isNext || item.waitsFor !== undefined || item.after !== undefined
          ? `${capitalized(when)}: «${preview(item.text)}»`
          : item.dueAt <= t
            ? `Отправляю: «${preview(item.text)}»`
            : `Отправлю ${when}: «${preview(item.text)}»`
      return (
        <Box key={`later-item-${item.id}`} flexDirection="row" alignItems="center" columnGap={2}>
          <Box flexGrow={1}>
            <Text color={item.isHeld ? 'warning' : 'suggestion'} tabular weight="bold">
              {line}
            </Text>
          </Box>
          <Button key={`later-now-${item.id}`} label="Сейчас" dimColor onPress={() => sendNow(item.id)} />
          <Button
            key={`later-cancel-${item.id}`}
            label="Отменить"
            dimColor
            onPress={() => void edit($, list => without(list, item.id))}
          />
        </Box>
      )
    })
    const queueBox =
      items.length === 0 ? (
        []
      ) : (
        <Box key="later-queue" flexDirection="column" alignItems="center" rowGap={1} width="100%">
          <Box key="later-list" flexDirection="column" alignItems="stretch" rowGap={1}>
            {rows}
          </Box>
          {items.length > SHOWN ? (
            <Text key="later-more" dimColor>
              {`и ещё ${items.length - SHOWN}, весь список: /later`}
            </Text>
          ) : (
            []
          )}
          {stopped && items.some(item => !item.isHeld) ? (
            <Text key="later-stopped" color="warning">
              Claude остановлен: отложенное не уйдёт, пока сам ему что-нибудь не напишешь.
            </Text>
          ) : (
            []
          )}
        </Box>
      )

    const toggle = (key: string, isOn: boolean, label: string, flip: () => Promise<void>) => (
      <Button key={key} label={`${isOn ? '✓' : '○'} ${label}`} {...(isOn ? { variant: 'primary' as const } : { dimColor: true })} onPress={flip} />
    )

    const laterRow = setting
      ? [
          toggle('set-continue', switches.autoContinue, 'Продолжать после лимита', () =>
            setSettings($, s => ({ ...s, autoContinue: !s.autoContinue })),
          ),
          <Button
            key="set-cap"
            label={`Потолок недели: ${switches.weekCap === null ? 'нет' : `${switches.weekCap}%`}`}
            dimColor
            onPress={() => setSettings($, s => ({ ...s, weekCap: CAPS[(CAPS.indexOf(s.weekCap) + 1) % CAPS.length] ?? null }))}
          />,
          <Button key="set-done" label="Готово" dimColor onPress={() => update($, isSetting, () => false)} />,
        ]
      : choice !== null
        ? [
            <Text key="later-armed" color="suggestion" weight="bold">
              {`${choice.isWritten ? 'Нажми Enter — сообщение' : 'Напиши сообщение —'} ${goesWhen(items, choice, t)}`}
            </Text>,
            <Button key="later-cancel" label="Отмена" dimColor onPress={() => void closePicker($)} />,
          ]
        : picking && typing
          ? [
              <Text key="later-ask" dimColor weight="bold">Через</Text>,
              <Input key="later-custom" placeholder="90 мин, 2ч, 1ч30м" submitLabel="ок" onSubmit={value => void custom(value)} />,
              <Button key="later-back" label="Назад" dimColor onPress={() => update($, isTyping, () => false)} />,
            ]
          : picking
            ? [
                <Text key="later-ask" dimColor weight="bold">Когда отправить?</Text>,
                ...(isBusy || hasNext(items)
                  ? [
                      <Button
                        key="later-next"
                        label={hasNext(items) ? 'следом' : 'когда закончит'}
                        onPress={() => void pick($, { isNext: true })}
                      />,
                    ]
                  : []),
                ...PRESETS.map(([minutes, label]) => (
                  <Button key={`later-${minutes}`} label={label} onPress={() => void pick($, { ms: minutes * MIN_MS })} />
                )),
                ...(cycle === 1 && reset === null
                  ? []
                  : [
                      <Button
                        key="later-reset"
                        label={cycle > 1 ? ordinalReset(cycle) : reset?.kind.startsWith('seven_day') ? 'после сброса недели' : 'после сброса'}
                        onPress={() => void pick($, { isReset: true })}
                      />,
                    ]),
                <Button key="later-other" label="другое" onPress={() => update($, isTyping, () => true)} />,
                <Button key="later-cancel" label="Отмена" dimColor onPress={() => void closePicker($)} />,
              ]
            : [
                <Button
                  key="later"
                  label={items.length > 0 ? 'Отложить ещё' : 'Отложить'}
                  dimColor
                  onPress={() => void openPicker()}
                />,
                <Button
                  key="sleep"
                  label={sleeping === null ? '☾ Я спать' : '✓ Я спать'}
                  {...(sleeping === null ? { dimColor: true } : { variant: 'primary' as const })}
                  onPress={() => (sleeping === null ? fallAsleep($) : wakeUp($))}
                />,
                <Button
                  key="settings"
                  label={switches.autoContinue ? '⚙ автопродолжение' : '⚙'}
                  {...(switches.autoContinue ? {} : { dimColor: true })}
                  onPress={() => void openSettings()}
                />,
              ]

    // What the night will do, and the one thing worth knowing now about it.
    const settling = sleeping === null ? 0 : sleeping.since + SETTLING_MS - t
    const asks = ASKING.has((await read($, { plugin: 'engine', key: 'mode' } as const)) ?? '')
    const advice: readonly [string, boolean] = asks
      ? ['Этот чат спрашивает разрешения, ночью на каждое отвечу «нет». Режим можно сменить под полем ввода.', true]
      : settling > 0 && !isBusy && items.length === 0
        ? ['Claude сейчас ничего не делает: напиши ему задание на ночь.', true]
        : settling > 0
          ? [`Ещё ${formatLeft(settling)} можно дописывать задания, потом твоё сообщение выключит режим.`, false]
          : ['Выключится само, когда напишешь.', false]
    const hint = setting ? (
      <Text key="set-hint" dimColor>
        Для этого чата. Работает, пока приложение открыто и компьютер не спит.
      </Text>
    ) : choice !== null && e.props.isWorking ? (
      // The engine hands over what is sent mid-turn only between two steps.
      <Text key="armed-hint" dimColor>
        Claude сейчас занят: отправленное появится здесь после его текущего шага.
      </Text>
    ) : choice?.isWritten ? (
      <Text key="armed-hint" dimColor>
        Claude остановлен, поэтому отправить сообщение нужно самому.
      </Text>
    ) : sleeping === null ? (
      []
    ) : (
      <Box key="sleep-hint" flexDirection="column" alignItems="center">
        <Text dimColor>Ночь: после лимита продолжу сам, вопросы соберу к утру.</Text>
        <Text {...(advice[1] ? { color: 'warning' } : { dimColor: true })}>{advice[0]}</Text>
      </Box>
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

    // Compaction waits for the running turn, so the controls wait for it too.
    const controls = compacting
      ? [<Text key="compacting" dimColor weight="bold">Сжимаю…</Text>]
      : e.props.isWorking
        ? []
        : confirming
          ? [
              <Text key="confirm" dimColor weight="bold">Сжать?</Text>,
              <Button key="compact-yes" label="Да" variant="primary" onPress={() => void compact()} />,
              <Button key="compact-no" label="Нет" onPress={() => update($, isConfirming, () => false)} />,
            ]
          : [<Button key="compact" label="Сжать" dimColor onPress={() => update($, isConfirming, () => true)} />]

    const laterBox = (
      <Box key="later-row" flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={2} rowGap={1}>
        {laterRow}
      </Box>
    )

    if (Svg === undefined) {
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
              {setting ? [] : controls}
            </Box>
          )}
          {nightBox}
          {resumeBox}
          {queueBox}
          {laterBox}
          {hint}
        </Box>
      )
    }

    // Gauges side by side, each a label over its bar; below them what the
    // unattended modes did, a waiting continuation and the waiting messages,
    // then the buttons on a row of their own, which the time picker and the
    // switches take whole while they are open.
    const fill = contextMeter(await read($, context), await read($, compactedTo))
    const meters = [...limitMeters(list, t), ...(fill === null ? [] : [fill])]
    const isChoosing = (choice === null && picking) || setting

    return (
      <Box flexDirection="column" alignItems="center" rowGap={1} width="100%">
        <Box flexDirection="row" flexWrap="wrap" justifyContent="center" columnGap={5} rowGap={1}>
          {meters.map(meter => (
            <Box key={`meter-${meter.key}`} flexDirection="column" alignItems="center" flexShrink={0}>
              <Box flexDirection="row" alignItems="center" columnGap={2}>
                <Text color={meter.color} tabular weight="bold">
                  {meter.label}
                </Text>
                {meter.detail === '' ? [] : <Text dimColor tabular>{meter.detail}</Text>}
              </Box>
              <Svg
                source={barOf(meter.percent, meter.color)}
                alt={meter.detail === '' ? meter.label : `${meter.label}, ${meter.detail}`}
                width={BAR_WIDTH}
                height={4}
              />
            </Box>
          ))}
        </Box>
        {nightBox}
        {resumeBox}
        {queueBox}
        <Box flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={3} rowGap={1}>
          {fill === null || isChoosing ? [] : controls}
          {laterBox}
        </Box>
        {hint}
      </Box>
    )
  })
}
