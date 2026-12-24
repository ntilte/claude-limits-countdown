import { describe, expect } from 'claude-code/testing'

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

const RESUMED = 'Лимит сбросился. Продолжай с того места, где остановился.'
const NIGHT_TEXT = /^Пока тебя не было/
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
  test('the ⚙ opens them in place of the buttons; each is kept for the session', async ($, on) => {
    const { store } = world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    await $.session.measure({ context: FILLED, rateLimits: LIMITS, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ key: 'settings' }))?.text).toBe('⚙')
    await ui.press({ key: 'settings' })
    expect(await ui.find({ key: 'compact' })).toBeUndefined()
    expect((await ui.findAll({ type: 'Button' })).map(button => button.text)).toEqual([
      '○ Продолжать после лимита',
      'Потолок недели: нет',
      'Готово',
    ])

    await ui.press({ key: 'set-continue' })
    await ui.press({ key: 'set-cap' })
    expect((await ui.find({ key: 'set-continue' }))?.text).toBe('✓ Продолжать после лимита')
    expect((await ui.find({ key: 'set-cap' }))?.text).toBe('Потолок недели: 80%')
    expect(store['mode:one']).toEqual({
      settings: { autoContinue: true, weekCap: 80 },
      away: null,
      resume: null,
      night: null,
    })

    await ui.press({ key: 'set-done' })
    expect((await ui.find({ key: 'settings' }))?.text).toBe('⚙ автопродолжение')
    expect(await ui.find({ key: 'compact' })).toBeDefined()
  })

  test('they outlive a restart', async ($, on) => {
    world(on, LIMITS, modes({ autoContinue: true, away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ key: 'settings' }))?.text).toBe('⚙ автопродолжение')
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')
  })
})

describe('auto-continue', () => {
  test('a limit hit waits for the reset, then goes on by itself', async ($, on) => {
    const { clock, skip } = world(on, SPENT_SESSION, modes({ autoContinue: true }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit' })
    expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу после сброса через 2 ч 55 мин')

    await skip(174 * MIN)
    expect(sent).toEqual([])
    await clock.advance(2 * MIN)
    expect(sent).toEqual([RESUMED])
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Пока тебя не было: 1 продолжение')

    await ui.press({ key: 'night-ok' })
    expect(await ui.find({ type: 'Text', text: NIGHT_TEXT })).toBeUndefined()
  })

  test('off, a limit hit waits for the person', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION)
    const { sent } = composer(on)
    await $.session.start(START)

    await $.classic.StopFailure({ error: 'rate_limit' })
    await skip(180 * MIN)
    expect(sent).toEqual([])
  })

  test('switched on after the limit was hit, it still waits for the reset', async ($, on) => {
    const { skip } = world(on, SPENT_SESSION)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit' })
    await ui.press({ key: 'settings' })
    await ui.press({ key: 'set-continue' })
    expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу после сброса через 2 ч 55 мин')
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
    expect((await ui.find({ type: 'Text', text: /^Неделя на/ }))?.text).toBe(
      'Неделя на 92%, дальше сам не продолжаю (потолок 90%).',
    )
    await skip(180 * MIN)
    expect(sent).toEqual([])
  })

  test('a passing API error is tried again after 5 minutes; failing at once three times stops it', async ($, on) => {
    const { skip } = world(on, LIMITS, modes({ autoContinue: true }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    for (let round = 1; round <= 3; round += 1) {
      await $.classic.StopFailure({ error: 'overloaded' })
      expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу после ошибки через 5 мин')
      await skip(6 * MIN)
      expect(sent).toHaveLength(round)
    }
    await $.classic.StopFailure({ error: 'overloaded' })
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /подряд упал/ })).toBeDefined()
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
  test('one press: Claude is told at once, and told again when it is off', async ($, on) => {
    const { store, told } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ key: 'sleep' }))?.text).toBe('☾')
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBeUndefined()
    await ui.press({ key: 'sleep' })
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')
    expect((await ui.find({ key: 'sleep' }))?.text).toBe('☾')
    expect(await ui.find({ type: 'Text', text: /^Ночь: после лимита продолжу сам/ })).toBeDefined()
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE)])
    expect(store['mode:one']).toMatchObject({ away: { since: NOW } })

    await ui.press({ key: 'sleep' })
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBeUndefined()
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE), expect.stringMatching(DAY_NOTE)])
    expect(store['mode:one']).toMatchObject({ away: null })
  })

  test('in the first hour the person still sets up the night; later their message ends it', async ($, on) => {
    const { skip, told, toasts } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await turn($)
    await ui.press({ key: 'sleep' })
    expect(await ui.find({ type: 'Text', text: /^Claude сейчас ничего не делает/ })).toBeDefined()

    await say($, 'Собери ролик, я спать')
    await $.turn.start({ text: '', turnId: 'turn' })
    expect((await ui.find({ type: 'Text', text: /^Ещё/ }))?.text).toBe('Ещё 1 ч можно дописывать задания, потом твоё сообщение выключит режим.')
    await skip(36 * MIN)
    await say($, 'И поищи звуки')
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')

    await skip(25 * MIN)
    expect(await ui.find({ type: 'Text', text: 'Выключится само, когда напишешь.' })).toBeDefined()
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
    expect((await say($, 'Проверь сборку')).drop).toMatch(/^Отложено/)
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
    const { skip } = world(on, SPENT_SESSION)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.classic.StopFailure({ error: 'rate_limit' })
    expect(await ui.find({ type: 'Text', text: /^Продолжу/ })).toBeUndefined()
    await ui.press({ key: 'sleep' })
    expect((await ui.find({ type: 'Text', text: /^Продолжу/ }))?.text).toBe('Продолжу после сброса через 2 ч 55 мин')
    await skip(176 * MIN)
    expect(sent).toEqual([RESUMED])
  })

  test('a question is answered for the person and kept for the morning', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [QUESTION] })).deny).toMatch(/^Пользователь спит/)
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Пока тебя не было: 1 вопрос на потом')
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
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Пока тебя не было: 1 отказ на запрос разрешения')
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
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Пока тебя не было: 1 подталкивание, Claude написал ГОТОВО')
  })

  test('one that stops twice doing nothing is let be', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await turn($, { reply: 'Жду ответа.', isIdle: true })).block).toBeDefined()
    expect((await finish($, { reply: 'Жду ответа.', isIdle: true })).block).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /не продолжает/ })).toBeDefined()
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

    await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'Сводка', toolUses: [] }] })
    expect(told()).toEqual([expect.stringMatching(NIGHT_NOTE)])
  })

  test('a chat that asks for permissions says what the night will make of it', async ($, on) => {
    world(on, LIMITS, modes({ away: ASLEEP }))
    on('state.get', { plugin: 'engine', key: 'mode' }, () => ({ value: { value: 'default', version: 1 } }))
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect(await ui.find({ type: 'Text', text: /^Этот чат спрашивает разрешения/ })).toBeDefined()
  })

  test('a session 0.10 left autonomous sleeps until the person writes', async ($, on) => {
    const { told } = world(on, LIMITS, {
      'mode:one': {
        settings: { autoContinue: true, autonomous: true, weekCap: null },
        resume: null,
        night: { since: NOW - 60 * MIN, resumes: 1, nudges: 0, questions: [], isDone: true },
      },
    })
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBe('primary')
    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Пока тебя не было: 1 продолжение, Claude написал ГОТОВО')
    await say($, 'Привет')
    expect((await ui.find({ key: 'sleep' }))?.props.variant).toBeUndefined()
    expect(told()).toEqual([expect.stringMatching(DAY_NOTE)])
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
  })

  test('the same one in other words is not asked twice; the newest list leads', async () => {
    expect(isSameQuestion('Иконка корзины в шапке похожа на ведро. Перерисовать?', 'Перерисовать иконку корзины?')).toBe(true)
    expect(isSameQuestion('Сделать заголовок страницы заметнее?', 'Сделать кнопку оплаты и меню крупнее?')).toBe(false)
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

    expect((await ui.find({ type: 'Text', text: NIGHT_TEXT }))?.text).toBe('Пока тебя не было: 3 вопроса на потом, Claude написал ГОТОВО')
    await ui.press({ key: 'night-questions' })
    expect((await ui.findAll({ type: 'Text', text: /^\d\. / })).map(t => t.text)).toEqual([
      '1. Страницу 12 переписать?',
      '2. Заголовок почти не виден. Сделать его крупнее и заметнее?',
      '3. Кнопка menu_button (в шапке) не нажимается. Починить её? Она на картинке.',
    ])

    await say($, '1 да, 3 нет')
    expect(told()[0]).toMatch(/^Над полем ввода пользователь видит[^]*\n1\. Страницу 12 переписать\?\n2\. Заголовок[^]*\n3\. Кнопка/)
    expect(told()[1]).toMatch(DAY_NOTE)
    expect(await ui.find({ type: 'Text', text: NIGHT_TEXT })).toBeDefined()

    await say($, 'И ещё одно')
    expect(await ui.find({ type: 'Text', text: NIGHT_TEXT })).toBeUndefined()
    expect(told()).toHaveLength(2)
  })
})

describe('limits as Claude sees them', () => {
  const at = (percentUsed: number, resetsAt = '2026-10-16T20:00:00Z') => [{ kind: 'five_hour', percentUsed, resetsAt }]

  test('goes with the person’s message once the limit is near', async ($, on) => {
    const { told } = world(on, at(79))
    composer(on)
    await $.session.start(START)
    await say($, 'Сделай ролик')
    expect(told()).toEqual([])

    await $.session.measure({ context: FILLED, rateLimits: at(92), changed: ['rateLimits'] })
    expect(told()).toEqual([])
    await say($, 'И ещё один')
    expect(told()).toEqual([
      'Лимиты подписки пользователя на исходе: окно 5 часов на 92% (сброс через 2 ч 54 мин). ' +
        'Не начинай сейчас большое (пачку помощников, длинный прогон): доведи начатое до места, где можно остановиться, и сохрани сделанное. ' +
        'Если пользователь попросит большое, скажи ему об этом и предложи начать после сброса. ' +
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

    for (const percent of [78, 81, 84, 89]) await measure(percent)
    expect(told()).toEqual([expect.stringMatching(NEAR_NOTE)])
    expect(told()[0]).toMatch(/на 81%[^]*после сброса работа продолжится сама/)
    await measure(90)
    await measure(97)
    expect(told()).toHaveLength(3)
    await measure(98)
    expect(told()).toHaveLength(3)

    await measure(3, '2026-10-17T01:00:00Z')
    await measure(83, '2026-10-17T01:00:00Z')
    expect(told()).toHaveLength(4)
  })

  test('the week is told too, from 90%', async ($, on) => {
    const { told } = world(on, [...at(10), { kind: 'seven_day', percentUsed: 93, resetsAt: '2026-10-19T23:00:00Z' }])
    composer(on)
    await $.session.start(START)

    await say($, 'Привет')
    expect(told()[0]).toMatch(/на исходе: неделя на 93% \(сброс через 3 д 5 ч\)\./)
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
    expect(told()).toHaveLength(1)
  })
})
