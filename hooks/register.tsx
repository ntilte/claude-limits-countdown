import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage } from 'claude-code'

import type { Armed, Context, Later, Limit, Reading } from '../types'
import {
  BAR_WIDTH,
  barOf,
  contextMeter,
  describeContext,
  describeLimits,
  formatLeft,
  limitMeters,
  parseDelay,
  plural,
  preview,
} from './format'
import { nextReset, plain } from './limits'
import {
  AUTONOMOUS_PROMPT,
  AWAY_ANSWER,
  CAPS,
  cancelResume,
  clearNight,
  countTool,
  noteQuestions,
  nudgeOf,
  onFailure,
  personSpoke,
  restoreMode,
  resumeDue,
  setSettings,
} from './night'
import {
  add,
  addedText,
  closePicker,
  edit,
  nextCycle,
  ordinalReset,
  queueOf,
  resolveChain,
  sendDue,
  whenOf,
  without,
} from './queue'
import { LATE_MS, MIN_MS, NO_SETTINGS, sessionKey } from './state'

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
const settings = atom({ plugin: 'limits-countdown', key: 'settings' } as const, NO_SETTINGS)
const isSetting = atom({ plugin: 'limits-countdown', key: 'isSetting' } as const, false)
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
      description: 'Отложить сообщение: /later 2ч текст (сброс, отмена); можно несколько подряд',
    })
  } catch {
    // the band and its buttons work without either
  }
}

const dueOf = (choice: Armed, t: number) => choice.at ?? t + (choice.ms ?? 0)

// When an armed wait sends the next message, as a person reads it.
const armedWhen = (list: readonly Later[], choice: Armed, t: number) =>
  choice.isReset ? ordinalReset(nextCycle(list)) : `через ${formatLeft(dueOf(choice, t) - t)}`

// The wait is picked: a draft already in the prompt box is held as it is,
// otherwise the next message the person sends is.
async function pick($: EngineInterface, choice: Armed) {
  let draft = ''
  try {
    draft = (await $.prompt.read()).text.trim()
  } catch {
    // no box to read: the next message sent is taken instead
  }

  if (draft !== '' && !draft.startsWith('/')) {
    const added = await add($, draft, choice)
    if (added === null) $.ui.toast('Время сброса лимита пока неизвестно.')
    else await $.prompt.fill({ text: '' }).catch(() => undefined)
    return
  }

  await update($, armed, () => choice)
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
  await sendDue($)
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // A fresh session has no reading until its first reply: start from the
    // shared one, whose reset times are absolute and still right.
    const usage = await $.session.usage()
    const kept = await shared($)
    const start = usage.rateLimits.length > 0 ? { at: 0, limits: plain(usage.rateLimits) } : kept
    const t = await $.clock.now()
    if (start !== null) await adopt($, start)
    await update($, now, () => t)
    await update($, context, () => plainContext(usage.context))
    await update($, compactedTo, () => null)

    $.clock.every(TICK_MS, () => void tick($))
    await restoreQueue($, t)
    await restoreMode($, t)

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    // Only a reading that moved is news: an idle session's last one may be
    // older than what another session has shared since.
    if (e.changed.includes('rateLimits') && e.rateLimits.length > 0) {
      const reading = { at: await $.clock.now(), limits: plain(e.rateLimits) }
      await adopt($, reading)
      const kept = await shared($)
      if (kept === null || kept.at <= reading.at) await $.store.set(STORED, reading)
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
    }

    return result
  }).catch(($, e, next) => next(e)) // a fault here never stands in the compaction's way

  // The person's own message: one written after a picked wait is held;
  // any other means they are back, and nothing goes on in their place.
  on('prompt.submit', async ($, e, next) => {
    const kind = e.origin.kind
    const isPersons = kind === 'composer' || kind === 'bridge' || kind === 'sdk'
    if (!isPersons || e.isMeta || e.text.trim() === '') return next(e)

    const choice = await read($, armed)
    if (choice === null || e.command !== undefined) {
      if (e.command === undefined) await personSpoke($)
      return next(e)
    }

    const t = await $.clock.now()
    const added = await add($, e.text, choice)
    if (added === null) {
      await $.prompt.fill({ text: e.text }).catch(() => undefined)
      return { drop: 'Время сброса лимита пока неизвестно: сообщение вернул в поле ввода.' }
    }
    const lost = e.attachments !== undefined && e.attachments.length > 0 ? ' Вложения не сохраняются, уйдёт только текст.' : ''

    return { drop: `${addedText(await read($, queue), added, t)}${lost}` }
  }).catch(($, e, next) => next(e)) // a fault here never holds a message back

  // Esc on a running turn: the person is here.
  on('session.stop', ($, e, next) => {
    void personSpoke($)
    return next(e)
  })

  // A turn that died on an API error: a spent limit, an overloaded API.
  on('classic.StopFailure', async ($, e, next) => {
    const result = await next(e)
    await onFailure($, e.error)
    return result
  }).catch(($, e, next) => next(e))

  // The agent stopped of itself: in autonomous mode it is sent on.
  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    if (result.block !== undefined || result.preventContinuation) return result
    const nudge = await nudgeOf($, e)
    return nudge === null ? result : { ...result, block: nudge }
  }).catch(($, e, next) => next(e))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!(await read($, settings)).autonomous) return composed
    return {
      sections: [...composed.sections, { id: 'limits-countdown:autonomous', text: AUTONOMOUS_PROMPT, scope: 'session' as const }],
    }
  }).catch(($, e, next) => next(e))

  // In autonomous mode a question is answered at once: nobody is there.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (!(await read($, settings)).autonomous) return next(e)
    await noteQuestions($, e.questions.map(question => question.question))
    return { deny: AWAY_ANSWER }
  }).catch(($, e, next) => next(e))

  // Tool calls tell an agent at work from one that only talks.
  on('tool.call', async ($, e, next) => {
    if (e.tool !== 'AskUserQuestion') await countTool($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'later' }, async ($, e) => {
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
    } else {
      const ms = parseDelay(first)
      if (ms !== null) choice = { ms }
    }
    if (choice === null) {
      return { text: 'Не понял время. Примеры: /later 90 текст, /later 2ч текст, /later 1ч30м текст, /later сброс текст' }
    }

    if (text === '') {
      const picked = choice
      await update($, armed, () => picked)
      const when = picked.isReset ? armedWhen(list, picked, t) : `на ${formatLeft(dueOf(picked, t) - t)}`
      return { text: `Следующее сообщение будет отложено ${when}.` }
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

    if (list.length === 0 && contextLine === null && items.length === 0 && choice === null && pending === null && log === null) {
      return next(e)
    }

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
    const cycle = nextCycle(items)
    const reset = nextReset(list, t)

    const custom = async (value: string) => {
      const ms = parseDelay(value)
      if (ms === null) $.ui.toast('Не понял время. Примеры: 90, 2ч, 1ч30м')
      else await pick($, { ms })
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
            ...(log.questions.length > 0 ? [`${plural(log.questions.length, 'вопрос', 'вопроса', 'вопросов')} на потом`] : []),
            ...(log.isDone ? ['агент написал ГОТОВО'] : []),
          ]
    const nightBox =
      log === null || (nightParts.length === 0 && log.stop === undefined) ? (
        []
      ) : (
        <Box key="night" flexDirection="column" alignItems="center" rowGap={1} width="100%">
          <Box key="night-row" flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={2}>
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
          {showingQuestions
            ? log.questions.map((question, i) => (
                <Text key={`night-q-${i}`} dimColor>
                  {`${i + 1}. ${preview(question, 100)}`}
                </Text>
              ))
            : []}
        </Box>
      )

    const resumeBox =
      pending === null ? (
        []
      ) : (
        <Box key="resume" flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={2}>
          <Text color="suggestion" tabular weight="bold">
            {pending.at <= t
              ? 'Продолжаю…'
              : `${pending.why === 'limit' ? 'Продолжу после сброса' : 'Продолжу после ошибки'} через ${formatLeft(pending.at - t)}`}
          </Text>
          <Button key="resume-now" label="Сейчас" dimColor onPress={() => void resumeDue($, true)} />
          <Button key="resume-cancel" label="Отмена" dimColor onPress={() => void cancelResume($)} />
        </Box>
      )

    // Each waiting message on a row of its own, soonest first, the rows laid
    // out as a table: the texts from one left edge, the buttons in a column
    // on the right. A button stands taller than a line of text, so the rows
    // keep a line between them.
    const rows = items.slice(0, SHOWN).map(item => {
      const when = whenOf(items, item, t)
      const line =
        item.isHeld || item.waitsFor !== undefined || item.after !== undefined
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
          <Button key={`later-now-${item.id}`} label="Сейчас" dimColor onPress={() => void sendDue($, item.id)} />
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
        </Box>
      )

    const toggle = (key: string, isOn: boolean, label: string, flip: () => Promise<void>) => (
      <Button key={key} label={`${isOn ? '✓' : '○'} ${label}`} {...(isOn ? { variant: 'primary' as const } : { dimColor: true })} onPress={flip} />
    )
    const modes = [...(switches.autoContinue ? ['автопродолжение'] : []), ...(switches.autonomous ? ['автономно'] : [])]

    const laterRow = setting
      ? [
          toggle('set-continue', switches.autoContinue, 'Продолжать после лимита', () =>
            setSettings($, s => ({ ...s, autoContinue: !s.autoContinue })),
          ),
          toggle('set-autonomous', switches.autonomous, 'Автономно', () =>
            setSettings($, s => ({ ...s, autonomous: !s.autonomous })),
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
              {`Напишите сообщение — уйдёт ${armedWhen(items, choice, t)}`}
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
                <Text key="later-ask" dimColor weight="bold">Отправить через</Text>,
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
                  key="settings"
                  label={modes.length === 0 ? '⚙' : `⚙ ${modes.join(', ')}`}
                  {...(modes.length === 0 ? { dimColor: true } : {})}
                  onPress={() => void openSettings()}
                />,
              ]

    const hint = setting ? (
      <Text key="set-hint" dimColor>
        Для этой сессии. Работает, пока приложение открыто и компьютер не спит.
      </Text>
    ) : (
      []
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
        <Box flexDirection="row" flexWrap="wrap" justifyContent="center" alignItems="center" columnGap={3}>
          {fill === null || isChoosing ? [] : controls}
          {laterBox}
        </Box>
        {hint}
      </Box>
    )
  })
}
