import { describe, expect } from 'claude-code/testing'

import { nightDetails, nightTitle } from '../hooks/night-panel'
import { isSameQuestion, mergeQuestions, questionsOf } from '../hooks/questions'
import {
  ASLEEP,
  BAND,
  composer,
  FILLED,
  finish,
  LIMITS,
  MIN,
  modes,
  NOW,
  say,
  SPENT_SESSION,
  START,
  test,
  turn,
  TYPED,
  world,
} from './world'

const OFF = modes({ weekCap: null })
const RESUMED = 'Лимит сбросился. Продолжай с того места, где остановился.'
const HINT = { type: 'Text', text: /^(Напиши задание|На разрешения|Не продолжу)/ } as const
const NIGHT_TEXT = /^Без тебя/
const MORNING_TEXT = /^(Ночь|Продолжил|Без тебя)/
const NIGHT_NOTE = /^Пользователь нажал кнопку «Я спать»/
const DAY_NOTE = /^Пользователь вернулся/
const NEAR_NOTE = /^Лимиты подписки пользователя на исходе/
const QUESTION = {
  question: 'Какую библиотеку взять?',
  header: 'Библиотека',
  options: [
    { label: 'date-fns', description: 'Лёгкая' },
    { label: 'luxon', description: 'С часовыми поясами' },
  ],
  multiSelect: false,
}

describe('switches', () => {
  test('the ⚙ opens them under the buttons; each is kept for the session', async ($, on) => {
    const { store } = world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    await $.session.measure({ context: FILLED, rateLimits: LIMITS, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ key: 'settings' }))?.props.variant).toBeUndefined()
    await ui.press({ key: 'settings' })
    expect((await ui.findAll({ type: 'Button' })).slice(6).map(button => button.text)).toEqual([
      '✓ Продолжать после лимита',
      'нет',
      '80%',
      '90%',
      '95%',
    ])
    const cap = async () => (await ui.findAll({ type: 'Button' })).filter(({ key, props }) => /^set-cap/.test(key ?? '') && props.variant === 'primary').map(button => button.text)
    expect(await cap()).toEqual(['нет'])

    await ui.press({ key: 'set-continue' })
    await ui.press({ key: 'set-cap-90' })
    await ui.press({ key: 'set-cap-80' })
    expect((await ui.find({ key: 'set-continue' }))?.text).toBe('○ Продолжать после лимита')
    expect(await cap()).toEqual(['80%'])
    expect(store['mode:one']).toEqual({
      settings: { autoContinue: false, weekCap: 80 },
      away: null,
      resume: null,
      night: null,
      knowsNight: false,
      isChosen: true,
      at: NOW,
    })

    await ui.press({ key: 'set-done' })
    expect((await ui.find({ key: 'settings' }))?.props.variant).toBeUndefined()
    expect(await ui.find({ key: 'set-done' })).toBeUndefined()
  })

  test('they outlive a restart', async ($, on) => {
    world(on, LIMITS, modes({ autoContinue: false, away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')
    await ui.press({ key: 'settings' })
    expect((await ui.find({ key: 'set-continue' }))?.text).toBe('○ Продолжать после лимита')
  })

  test('an "off" kept by 0.18 was nobody’s choice', async ($, on) => {
    world(on, LIMITS, { 'mode:one': { settings: { autoContinue: false, weekCap: 80 }, away: null, resume: null, night: null } })
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'settings' })
    expect((await ui.find({ key: 'set-continue' }))?.text).toBe('✓ Продолжать после лимита')
    expect((await ui.find({ key: 'set-cap-80' }))?.props.variant).toBe('primary')
  })
})

describe('auto-continue', () => {
  test('a limit hit waits for the reset, then goes on by itself', async ($, on) => {
    const { clock, skip } = world(on, SPENT_SESSION, modes({ autoContinue: true }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit' })
    expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу через 2 ч 55 мин')

    await skip(174 * MIN)
    expect(sent).toEqual([])
    await clock.advance(2 * MIN)
    expect(sent).toEqual([RESUMED])
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Без тебя: 1 продолжение')

    await ui.press({ key: 'night-ok' })
    expect(await ui.find({ type: 'Text', text: NIGHT_TEXT })).toBeUndefined()
  })

  test('is on in every chat till switched off', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION)
    const { sent } = composer(on)
    await $.session.start(START)

    await $.classic.StopFailure({ error: 'rate_limit' })
    await skip(180 * MIN)
    expect(sent).toEqual([RESUMED])
  })

  test('off, a limit hit waits for the person', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION, OFF)
    const { sent } = composer(on)
    await $.session.start(START)

    await $.classic.StopFailure({ error: 'rate_limit' })
    await skip(180 * MIN)
    expect(sent).toEqual([])
  })

  test('switched on after the limit was hit, it still waits for the reset', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION, OFF)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit' })
    await ui.press({ key: 'settings' })
    await ui.press({ key: 'set-continue' })
    expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу через 2 ч 55 мин')
    await skip(176 * MIN)
    expect(sent).toEqual([RESUMED])
  })

  test('a week past its cap stops it, and says why', async ($, on) => {
    const { skip } = world(
      on,
      [
        { kind: 'five_hour', percentUsed: 100, resetsAt: '2026-10-16T20:00:00Z' },
        { kind: 'seven_day', percentUsed: 92, resetsAt: '2026-10-19T23:00:00Z' },
      ],
      modes({ autoContinue: true }),
    )
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit' })
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^Стоп: неделя/ }))?.text).toBe(
      'Стоп: неделя 92%, потолок 90%',
    )
    await skip(180 * MIN)
    expect(sent).toEqual([])
  })

  test('a passing API error is tried again, after a longer pause each time it fails at once', async ($, on) => {
    const { skip } = world(on, LIMITS, modes({ autoContinue: true }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    for (const [i, pause] of ['5 мин', '15 мин', '30 мин', '1 ч', '1 ч'].entries()) {
      await $.classic.StopFailure({ error: 'overloaded' })
      expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe(`Продолжу после ошибки через ${pause}`)
      // A notification whose turn fails too is no second failure of the same continuation.
      await $.turn.start({ text: '', turnId: 'turn' })
      await $.classic.StopFailure({ error: 'overloaded' })
      expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe(`Продолжу после ошибки через ${pause}`)
      await skip(61 * MIN)
      expect(sent).toHaveLength(i + 1)
    }
  })

  test('fifty continuations with nobody looking are enough', async ($, on) => {
    const night = { since: NOW, resumes: 50, nudges: 0, sent: 0, refusals: 0, questions: [] }
    const { skip } = world(on, LIMITS, modes({ autoContinue: true, night }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'overloaded' })
    await skip(6 * MIN)
    expect(sent).toEqual([])
    expect(await ui.find({ type: 'Text', text: 'Стоп: продолжал уже 50 раз' })).toBeDefined()
  })

  test('a 429 that is not the usage limit is a passing error, not hours of waiting', async ($, on) => {
    world(on, LIMITS, modes({ autoContinue: true }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({
      error: 'rate_limit',
      last_assistant_message: 'API Error: Server is temporarily limiting requests (not your usage limit)',
    })
    expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу после ошибки через 5 мин')
  })

  test('a week past its cap that resets before the session does stops nothing', async ($, on) => {
    const { skip } = world(
      on,
      [
        { kind: 'five_hour', percentUsed: 100, resetsAt: '2026-10-16T20:00:00Z' },
        { kind: 'seven_day', percentUsed: 92, resetsAt: '2026-10-16T19:00:00Z' },
      ],
      modes({ autoContinue: true }),
    )
    const { sent } = composer(on)
    await $.session.start(START)

    await $.classic.StopFailure({ error: 'rate_limit' })
    await skip(180 * MIN)
    expect(sent).toEqual([RESUMED])
  })

  test('a helper that died of the limit is not the main turn', async ($, on) => {
    world(on, SPENT_SESSION, modes({ autoContinue: true }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit', agent_id: 'helper' })
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
  })

  test('a turn begun by someone else overtakes a waiting continuation', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION, modes({ autoContinue: true }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await $.classic.StopFailure({ error: 'rate_limit' })

    // A background task's end, with the limit still spent.
    await $.turn.start({ text: '', turnId: 'turn' })
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
    await $.classic.StopFailure({ error: 'rate_limit' })
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeDefined()

    // The app's own continuation, right after the reset.
    await turn($)
    await skip(180 * MIN)
    expect(sent).toEqual([])
  })

  test('the person writing takes over from a waiting continuation', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION, modes({ autoContinue: true }))
    const { sent } = composer(on)
    await $.session.start(START)

    await $.classic.StopFailure({ error: 'rate_limit' })
    await say($, 'Я тут')
    await skip(180 * MIN)
    expect(sent).toEqual(['Я тут'])
  })

  test('a message of the queue due at the reset goes in place of "продолжай"', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION, modes({ autoContinue: true }))
    const { sent } = composer(on)
    await $.session.start(START)

    await $.command.run({ command: 'later', args: 'сброс Дальше по плану', ...TYPED })
    await $.classic.StopFailure({ error: 'rate_limit' })
    await skip(177 * MIN)
    expect(sent).toEqual(['Дальше по плану'])
  })
})

describe('«Я спать»', () => {
  test('one press turns it on, one turns it off, and Claude is told as it next reads', async ($, on) => {
    const { store, told } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBeUndefined()
    await ui.press({ key: 'sleep' })
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')
    expect(await ui.find(HINT)).toBeDefined()
    expect(store['mode:one']).toMatchObject({ away: { since: NOW }, knowsNight: false })
    expect(told()).toEqual([])
    await turn($, { reply: 'ГОТОВО' })
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE)])
    await ui.press({ key: 'night-ok' })

    await ui.press({ key: 'sleep' })
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBeUndefined()
    expect(store['mode:one']).toMatchObject({ away: null, knowsNight: true }) // Claude is still to hear
    await turn($)
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE), expect.stringMatching(DAY_NOTE)])
    expect(store['mode:one']).toBeUndefined() // nothing worth keeping on disk
  })

  test('pressed back and forth it tells Claude nothing, or one thing', async ($, on) => {
    const { clock, told } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const press = async (times: number) => {
      for (let i = 0; i < times; i += 1) await ui.press({ key: 'sleep' })
    }
    await press(6)
    await say($, 'Привет')
    await turn($)
    expect(told()).toEqual([])

    // While Claude works it is told once the button is let be, or as its next tool starts.
    await $.turn.start({ text: '', turnId: 'turn' })
    await press(3)
    await clock.advance(4_000)
    await press(2)
    await clock.advance(4_000)
    expect(told()).toEqual([])
    await clock.advance(1_000)
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE)])
    await press(1)
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE), expect.stringMatching(DAY_NOTE)])
    await press(2)
    await clock.advance(10_000)
    expect(told()).toHaveLength(2)
  })

  test('what a press picked up goes with it; what the night itself waits for stays', async ($, on) => {
    const { clock } = world(on, SPENT_SESSION, OFF)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const waits = async () => (await ui.find({ type: 'Text', text: /^Продолжу через/ })) !== undefined
    await $.classic.StopFailure({ error: 'rate_limit' })
    await clock.advance(MIN)
    await ui.press({ key: 'sleep' })
    expect(await waits()).toBe(true)
    await ui.press({ key: 'sleep' })
    expect(await waits()).toBe(false)

    await ui.press({ key: 'sleep' })
    await clock.advance(MIN)
    await $.classic.StopFailure({ error: 'rate_limit' })
    await ui.press({ key: 'sleep' })
    expect(await waits()).toBe(true)
  })

  test('in the first hour the person still sets up the night; later their message ends it', async ($, on) => {
    const { skip, told, toasts } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await turn($)
    await ui.press({ key: 'sleep' })
    expect(await ui.find({ type: 'Text', text: 'Напиши задание на ночь' })).toBeDefined()

    await say($, 'Собери ролик, я спать')
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE)])
    await $.turn.start({ text: '', turnId: 'turn' })
    expect(await ui.find(HINT)).toBeUndefined() // all is well: nothing to say
    await skip(36 * MIN)
    await say($, 'И поищи звуки')
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')

    await skip(25 * MIN)
    expect(await ui.find(HINT)).toBeUndefined()
    expect(told()).toHaveLength(1)
    await say($, 'Доброе утро')
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBeUndefined()
    expect(told()[1]).toMatch(DAY_NOTE)
    expect(toasts).toHaveLength(1)
  })

  test('a message put off, a queued one and a notification leave it on; a command ends it', async ($, on) => {
    const { skip } = world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    const isAsleep = async () => (await ui.find({ key: 'sleep' }))?.props.variant === 'primary'
    await skip(120 * MIN)

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-120' })
    expect((await say($, 'Проверь сборку')).drop).toMatch(/Отложено/)
    await $.prompt.submit({ text: '/later 2ч Ещё', command: { name: 'later', args: '2ч Ещё' }, origin: { kind: 'composer' }, wait: false })
    await $.prompt.submit({ text: 'Рендер готов', origin: { kind: 'task-notification' }, wait: false })
    await $.session.stop({ isTurnRunning: true, source: 'user' })
    expect(await isAsleep()).toBe(true)

    await $.prompt.submit({ text: '/review', command: { name: 'review', args: '' }, origin: { kind: 'composer' }, wait: false })
    expect(await isAsleep()).toBe(false)
  })

  test('a picture with no words is the person’s word too', async ($, on) => {
    const { skip, told } = world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    await skip(120 * MIN)

    await $.prompt.submit({ text: '', attachments: [{ type: 'image' }], origin: { kind: 'composer' }, wait: false })
    expect(told()).toEqual([expect.stringMatching(DAY_NOTE)])
  })

  test('a limit is waited out with no switch of its own, pressed before or after it was hit', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION, OFF)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit' })
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
    await ui.press({ key: 'sleep' })
    expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу через 2 ч 55 мин')
    await skip(176 * MIN)
    expect(sent).toEqual([RESUMED])
  })

  test('a question is answered for the person and kept for the morning', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [QUESTION] })).deny).toMatch(/^Пользователь спит/)
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Без тебя: 1 вопрос')
    await ui.press({ key: 'night-questions' })
    expect((await ui.find({ type: 'Text', text: /^1\. / }))?.text).toBe('1. Какую библиотеку взять?')
  })

  test('a request for permission gets a no and is counted, so the work goes on', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'git push' } })
    expect(answer.decision).toEqual({ behavior: 'deny', message: expect.stringMatching(/^Пользователь спит, разрешить некому/) })
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Без тебя: 1 отказ')
  })

  test('off, questions, permissions and stops are the person’s', async ($, on) => {
    world(on, LIMITS)
    await $.session.start(START)

    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [QUESTION] })).deny).toBeUndefined()
    expect((await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'git push' } })).decision).toBeUndefined()
    expect((await turn($, { reply: 'Продолжить?' })).block).toBeUndefined()
  })

  test('a stop is sent on until Claude writes ГОТОВО', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await turn($, { reply: 'Сделал половину. Продолжить?' })).block).toMatch(/^Пользователь спит/)
    expect((await finish($, { reply: 'Всё сделано.\n\n**ГОТОВО**' })).block).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Без тебя: 1 подталкивание, готово')
    expect(await ui.find(HINT)).toBeUndefined()
  })

  test('one that stops twice doing nothing is let be', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await turn($, { reply: 'Жду ответа.', isIdle: true })).block).toBeDefined()
    expect((await finish($, { reply: 'Жду ответа.', isIdle: true })).block).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Claude остановился, ждёт тебя' })).toBeDefined()
  })

  test('work of its own running in the background is waited for, not pushed', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    await $.session.start(START)

    expect((await turn($, { reply: 'Жду, пока соберётся.', tasks: [{ type: 'shell' }] })).block).toBeUndefined()
  })

  test('told again after a compaction, which sums the first word up', async ($, on) => {
    const { told } = world(on, LIMITS, modes({ away: ASLEEP }))
    on('session.compact', () => ({ messages: [{ role: 'user', text: 'Сводка', toolUses: [] }], tokensAfter: 30_000 }))
    await $.session.start(START)

    await turn($, { reply: 'ГОТОВО' })
    expect(told()).toEqual([]) // told by the chat's earlier run
    await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'Сводка', toolUses: [] }] })
    await turn($, { reply: 'ГОТОВО' })
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE)])
  })

  test('a chat that asks for permissions says what the night will make of it', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    on('state.get', { plugin: 'engine', key: 'mode' }, () => ({ value: { value: 'default', version: 1 } }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find(HINT))?.text).toBe('Напиши задание на ночь. На разрешения отвечу «нет»')
    await $.turn.start({ text: '', turnId: 'turn' })
    expect((await ui.find(HINT))?.text).toBe('На разрешения отвечу «нет»')
  })

  test('a session 0.10 left autonomous is told once that it is not', async ($, on) => {
    const { store, told } = world(on, LIMITS, { 'mode:one': { settings: { autoContinue: true, autonomous: true, weekCap: null }, resume: null, night: null } })
    composer(on)
    await $.session.start(START)
    expect(told()).toEqual([expect.stringMatching(/автономный режим выключен/)])
    expect(JSON.stringify(store)).not.toMatch(/autonomous/)
  })

  test('Claude stopping of itself with the limit spent goes on after the reset', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION, modes({ away: ASLEEP }))
    const { sent } = composer(on)
    await $.session.start(START)

    expect((await turn($, { reply: 'Половина готова, лимит кончился. Продолжить?' })).block).toBeUndefined()
    await skip(180 * MIN)
    expect(sent).toEqual([RESUMED])
  })

  test('a server left on: asked after an hour, and no longer waited for', async ($, on) => {
    const { skip } = world(on, LIMITS, modes({ away: ASLEEP }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    const tasks = [{ type: 'shell' }]

    expect((await turn($, { reply: 'Сервер запущен. Продолжить?', tasks })).block).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^Проверю/ }))?.text).toBe('Проверю фоновую работу через 1 ч')
    await skip(61 * MIN)
    expect(sent).toEqual([expect.stringMatching(/^Фоновая работа идёт уже час/)])
    expect((await turn($, { reply: 'Это сервер. Продолжить?', tasks })).block).toMatch(/^Пользователь спит/)
  })

  test('only the word by itself is ГОТОВО', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)

    for (const reply of ['Осталось две страницы, поэтому пока не пишу ГОТОВО.', 'Страница 3 ещё НЕ ГОТОВО', 'Соберётся, проверю и напишу ГОТОВО.']) {
      expect((await turn($, { reply })).block).toBeDefined()
    }
    for (const reply of ['Сделал.\n\nГОТОВО', 'Сделал.\n**ГОТОВО.**', 'Сделал.\n\n«ГОТОВО» ✅', 'Всё собрал. ГОТОВО']) {
      expect((await turn($, { reply })).block).toBeUndefined()
    }
  })

  test('after Stop nothing is done or said in the person’s place until they write', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await $.session.stop({ isTurnRunning: true, source: 'user' })

    // A shell of the stopped turn ends and wakes Claude.
    expect((await turn($, { reply: 'Меня остановили, жду.' })).block).toBeUndefined()
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [QUESTION] })).deny).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Не продолжу, пока не напишешь Claude' })).toBeDefined()

    await say($, 'Ладно, продолжай')
    expect((await turn($, { reply: 'Продолжить?' })).block).toBeDefined()
  })

  test('a message written in the first hour and handed over after it still sets up the night', async ($, on) => {
    const { skip, told } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await ui.press({ key: 'sleep' })
    await skip(50 * MIN)
    await $.tool.call({ tool: 'Bash', command: 'long' })
    await skip(20 * MIN)

    await $.prompt.submit({ text: 'И поищи звуки', origin: { kind: 'composer' }, turnId: 'turn', wait: false })
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')
    expect(told()).toHaveLength(1)
  })

  test('questions nobody has read outlive a second press and a word in the first hour', async ($, on) => {
    world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await ui.press({ key: 'sleep' })
    await turn($, { reply: '## Вопросы на потом\n1. Удалить кэш?\n\nГОТОВО' })
    await ui.press({ key: 'sleep' })
    await ui.press({ key: 'sleep' })
    await say($, 'И ещё одно')
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Без тебя: 1 вопрос')
  })
})

describe('questions for the morning', () => {
  const LIST = [
    'Сделал пять страниц.',
    '',
    '## Вопросы на потом',
    '',
    'Всё это меняет вид сайта, поэтому без тебя не трогал:',
    '',
    '1. **Заголовок почти не виден.** Сделать его крупнее и заметнее?',
    '2. Кнопка `menu_button` (в шапке) не нажимается. Починить её?',
    '   Она на [картинке](images/3.png).',
    '',
    'Отчёт лежит рядом.',
    '',
    'ГОТОВО',
  ].join('\n')

  test('read from the reply as Claude writes them', async () => {
    expect(questionsOf(LIST)).toEqual([
      'Заголовок почти не виден. Сделать его крупнее и заметнее?',
      'Кнопка menu_button (в шапке) не нажимается. Починить её? Она на картинке.',
    ])
    expect(questionsOf('**Вопросы на потом**\n- Сменить шрифт?\n  - на крупный\n- Удалить кэш?\nГОТОВО')).toHaveLength(2)
    expect(questionsOf('**Вопросы на потом:**\nНужна ли вторая страница?\n\nГОТОВО')).toEqual(['Нужна ли вторая страница?'])
    expect(questionsOf('**Вопросы на потом:** нет.\n\nГОТОВО')).toEqual([])
    expect(questionsOf('Claude пишет «Вопросы на потом» прямо в ответе.\n1. Раз')).toEqual([])
    expect(questionsOf('### 4. ❓ Вопросы на потом\n\n1. **Кэш.**\n\n   Удалить его?\n\n2. Нужен ли звук?\nГОТОВО')).toEqual(['Кэш. Удалить его?', 'Нужен ли звук?'])
    expect(questionsOf('## Вопросы на потом\n\n- Нет.\n\nГОТОВО')).toEqual([])
    expect(questionsOf('## Вопросы на потом\n1. Удалить кэш?\n\nВопросы на потом собрал выше.\n\nГОТОВО')).toEqual(['Удалить кэш?'])
  })

  test('the same one in other words is not asked twice; the newest list leads', async () => {
    expect(isSameQuestion('Иконка корзины в шапке похожа на ведро. Перерисовать?', 'Перерисовать иконку корзины?')).toBe(true)
    expect(isSameQuestion('Сделать заголовок страницы заметнее?', 'Сделать кнопку оплаты и меню крупнее?')).toBe(false)
    expect(isSameQuestion('Влить ветку covers в main?', 'Влить ветку render в main?')).toBe(false)
    expect(isSameQuestion('Удалить версию 1.2?', 'Удалить версию 1.3?')).toBe(false)
    expect(mergeQuestions(['Сделать заголовок заметнее?', 'Страницу 12 переписать?'], ['Удалить старые картинки?', 'Заголовок почти не виден. Сделать его крупнее и заметнее?'])).toEqual([
      'Сделать заголовок заметнее?',
      'Страницу 12 переписать?',
      'Удалить старые картинки?',
    ])
  })

  test('shown in the morning; Claude learns the numbers; the next message clears them', async ($, on) => {
    const { skip, told } = world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await turn($, { reply: LIST })
    await turn($, { reply: 'Ещё одно дело.\n\n## Вопросы на потом\n1. Страницу 12 переписать?\n\nГОТОВО' })
    await skip(480 * MIN)

    expect((await ui.find({ type: 'Text', text: MORNING_TEXT }))?.text).toBe('Ночь: всё готово')
    expect((await ui.find({ key: 'night-questions' }))?.text).toBe('3 вопроса')
    await ui.press({ key: 'night-questions' })
    expect((await ui.findAll({ type: 'Text', text: /^\d\. / })).map(t => t.text)).toEqual([
      '1. Страницу 12 переписать?',
      '2. Заголовок почти не виден. Сделать его крупнее и заметнее?',
      '3. Кнопка menu_button (в шапке) не нажимается. Починить её? Она на картинке.',
    ])

    await say($, '1 да, 3 нет')
    expect(told()[0]).toMatch(/^Над полем ввода пользователь видит[^]*\n1\. Страницу 12 переписать\?\n2\. Заголовок[^]*\n3\. Кнопка/)
    expect(told()[1]).toMatch(DAY_NOTE)
    // The turn this message starts is theirs: how the night ended stays.
    await turn($, { reply: 'Сделано.' })
    expect((await ui.find({ type: 'Text', text: MORNING_TEXT }))?.text).toBe('Ночь: всё готово')

    await say($, 'И ещё одно')
    expect(await ui.find({ type: 'Text', text: MORNING_TEXT })).toBeUndefined()
    expect(told()).toHaveLength(2)
  })

  test('work that goes on by itself after that is news again', async ($, on) => {
    const { skip, usage } = world(on, LIMITS, modes({ autoContinue: true, away: ASLEEP }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await turn($, { reply: LIST })
    await skip(480 * MIN)
    await say($, '1 да')
    await $.turn.start({ text: '', turnId: 'turn' })
    usage.rateLimits = []
    await $.classic.StopFailure({ error: 'overloaded' })
    await skip(10 * MIN)
    expect(sent).toHaveLength(2)
    expect((await ui.find({ type: 'Text', text: MORNING_TEXT }))?.text).toBe('Продолжил без тебя')
  })

  test('on the desktop how it ended is in sight, the figures under the pointer', async () => {
    const log = { since: NOW, resumes: 0, nudges: 0, sent: 0, refusals: 0, questions: [] as string[] }
    expect(nightTitle({ ...log, resumes: 2, sent: 3, isDone: true })).toBe('Ночь: всё готово')
    expect(nightDetails({ ...log, resumes: 2, nudges: 1, sent: 3, refusals: 1 })).toEqual([
      'Продолжений: 2',
      'Остановок на полпути: 1',
      'Отправлено заданий: 3',
      'Отказов в разрешении: 1',
    ])
    // What was not allowed may be left undone, so it is said.
    expect(nightTitle({ ...log, refusals: 1, isDone: true })).toBe('Ночь: готово, 1 отказ')
    expect(nightTitle({ ...log, resumes: 1 })).toBe('Продолжил без тебя')
    expect(nightTitle({ ...log, sent: 1, refusals: 2 })).toBe('Без тебя: 1 задание, 2 отказа')
    expect(nightTitle({ ...log, questions: ['Удалить кэш?'] })).toBe('Без тебя')
    expect(nightTitle({ ...log, resumes: 1, stop: 'Не продолжил: приложение было закрыто' })).toBe('Не продолжил: приложение было закрыто')
  })
})

describe('limits as Claude sees them', () => {
  const at = (percentUsed: number, resetsAt = '2026-10-16T20:00:00Z') => [{ kind: 'five_hour', percentUsed, resetsAt }]

  test('goes with the person’s message once the limit is near', async ($, on) => {
    const { told } = world(on, at(89), OFF)
    composer(on)
    await $.session.start(START)
    await say($, 'Сделай ролик')
    expect(told()).toEqual([])

    await $.session.measure({ context: FILLED, rateLimits: at(92), changed: ['rateLimits'] })
    expect(told()).toEqual([])
    await say($, 'И ещё один')
    expect(told()).toEqual([
      'Лимиты подписки пользователя на исходе: окно 5 часов на 92% (сброс через 2 ч 54 мин). После сброса это предупреждение не действует. ' +
        'Это не срок: не торопись и не сокращай ни работу, ни проверки, ни ответ, только сохраняй сделанное по ходу. ' +
        'Перед действительно большим (пачка помощников, прогон на часы) один раз скажи пользователю, сколько осталось, и пусть решит он. ' +
        'Если лимит кончится, работа встанет, пока пользователь не напишет сам.',
    ])
    await say($, 'Спасибо')
    expect(told()).toHaveLength(1)
  })

  test('in the middle of a turn it is told once a step, and anew in the next window', async ($, on) => {
    const { told } = world(on, at(70), modes({ autoContinue: true }))
    await $.session.start(START)
    const measure = (percent: number, resetsAt?: string) =>
      $.session.measure({ context: FILLED, rateLimits: at(percent, resetsAt), changed: ['rateLimits'] })
    await $.turn.start({ text: '', turnId: 'turn' })

    for (const percent of [80, 89, 91, 94]) await measure(percent)
    expect(told()).toEqual([expect.stringMatching(NEAR_NOTE)])
    expect(told()[0]).toMatch(/на 91%[^]*после сброса работа продолжится сама/)
    await measure(95)
    expect(told()).toHaveLength(1)
    await measure(96)
    expect(told()[1]).toMatch(/сделай паузу[^]*последней строкой ПАУЗА/)
    await measure(98)
    expect(told()).toHaveLength(2)

    await measure(3, '2026-10-17T01:00:00Z')
    await measure(92, '2026-10-17T01:00:00Z')
    expect(told()).toHaveLength(3)
  })

  test('promises to go on only where the work will', async ($, on) => {
    const week = { kind: 'seven_day', percentUsed: 91, resetsAt: '2026-10-19T23:00:00Z' }
    const { told } = world(on, [...at(92), week], modes({ autoContinue: true }))
    composer(on)
    await $.session.start(START)
    await say($, 'Работай') // the week is past its cap of 90%
    expect(told()[0]).toMatch(/работа встанет/)

    await $.command.run({ command: 'later', args: 'сброс Дальше по плану', ...TYPED })
    await $.session.measure({ context: FILLED, rateLimits: [...at(96), week], changed: ['rateLimits'] })
    await say($, 'Работай')
    expect(told()[1]).toMatch(/последней строкой ПАУЗА/)
  })

  test('the week is told too, from 95%', async ($, on) => {
    const week = (percentUsed: number) => [...at(10), { kind: 'seven_day', percentUsed, resetsAt: '2026-10-19T23:00:00Z' }]
    const { told } = world(on, week(94))
    composer(on)
    await $.session.start(START)

    await say($, 'Привет')
    expect(told()).toEqual([])
    await $.session.measure({ context: FILLED, rateLimits: week(96), changed: ['rateLimits'] })
    await say($, 'Дальше')
    expect(told()[0]).toMatch(/на исходе: неделя на 96% \(сброс через 3 д 5 ч\)\./)
  })
})

describe('the pause at the end of a window', () => {
  const at = (percentUsed: number, resetsAt = '2026-10-16T20:00:00Z') => [{ kind: 'five_hour', percentUsed, resetsAt }]
  const PAUSE = 'Готово два раздела, остался третий.\n\nПАУЗА'
  const RESET = Date.parse('2026-10-16T20:00:00Z') - NOW

  for (const [who, kept] of [['by day', modes({ autoContinue: true, weekCap: null })], ['by night', modes({ away: ASLEEP })]] as const) {
    test(`${who} the work goes on after the reset, once`, async ($, on) => {
      const { skip, usage } = world(on, at(97), kept)
      const { sent } = composer(on)
      await $.session.start(START)
      const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
      const waits = async () => (await ui.find({ type: 'Text', text: /^Продолжу через 2 ч 5\d мин/ })) !== undefined
      await $.turn.start({ text: '', turnId: 'turn' })
      await $.session.measure({ context: FILLED, rateLimits: at(97), changed: ['rateLimits'] })

      expect((await finish($, { reply: PAUSE })).block).toBeUndefined()
      expect(await waits()).toBe(true)
      expect(sent).toEqual([])
      usage.rateLimits = at(1, '2026-10-17T01:01:00Z')
      await skip(RESET + 2 * MIN)
      expect(sent).toEqual(['Лимит сбросился. Продолжай с того места, где остановился.'])

      // The word repeated in the new window puts nothing off.
      await turn($, { reply: PAUSE })
      expect(await ui.find({ type: 'Text', text: /^Продолжу через/ })).toBeUndefined()
    })
  }

  test('a window that ran out before the turn did is gone on with at once', async ($, on) => {
    const { skip, clock, usage } = world(on, at(97), modes({ autoContinue: true, weekCap: null }))
    const { sent } = composer(on)
    await $.session.start(START)
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.session.measure({ context: FILLED, rateLimits: at(97), changed: ['rateLimits'] })
    usage.rateLimits = at(1, '2026-10-17T01:01:00Z')
    await skip(RESET + MIN)
    await finish($, { reply: PAUSE })
    await clock.advance(75_000)
    expect(sent).toHaveLength(1)
  })

  test('with nothing to go on by itself, never asked for, or stopped by hand it is only a word', async ($, on) => {
    world(on, at(97), OFF)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const waits = async () => (await ui.find({ type: 'Text', text: /^Продолжу/ })) !== undefined
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.session.measure({ context: FILLED, rateLimits: at(97), changed: ['rateLimits'] })
    await finish($, { reply: PAUSE })
    expect(await waits()).toBe(false)

    await ui.press({ key: 'settings' })
    await ui.press({ key: 'set-continue' })
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.session.stop({ isTurnRunning: true, source: 'user' })
    await finish($, { reply: PAUSE })
    expect(await waits()).toBe(false)
    expect(sent).toEqual([])
  })
})

// What /clear carries over is checked on a live engine: the kit lets a test
// refuse a swap, not make one.
describe('/clear', () => {
  test('refused, it moves nothing', async ($, on) => {
    const { store, told } = world(on, LIMITS)
    composer(on)
    on('session.load', () => ({ skip: 'занято' }))
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await $.command.run({ command: 'later', args: '2ч Проверь сборку', ...TYPED })
    await ui.press({ key: 'sleep' })

    await $.session.load({ messages: [] })
    expect(store['later:one']).toHaveLength(1)
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')
    expect(told()).toEqual([])
  })
})
