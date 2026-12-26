import { describe, expect } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'

import { formatAt, parseDelay, preview } from '../hooks/format'
import { ASLEEP, BAND, composer, FILLED, finish, LATER_TEXT, LIMITS, LOCKED, MIN, modes, NOW, queueRows, say, SPENT_SESSION, START, test, TICK, turn, TYPED, world } from './world'

describe('parseDelay', () => {
  test('minutes, hours and both, in Russian or Latin letters', async () => {
    expect(parseDelay('90')).toBe(90 * MIN)
    expect(parseDelay('2ч')).toBe(120 * MIN)
    expect(parseDelay('1ч30м')).toBe(90 * MIN)
    expect(parseDelay('1 ч 30 мин')).toBe(90 * MIN)
    expect(parseDelay('1.5h')).toBe(90 * MIN)
    expect(parseDelay('1,5 часа')).toBe(90 * MIN)
    expect(parseDelay('45m')).toBe(45 * MIN)
    expect(parseDelay('1:30')).toBe(90 * MIN)
  })

  test('refuses what is no time, too short or too long', async () => {
    expect(parseDelay('')).toBeNull()
    expect(parseDelay('завтра')).toBeNull()
    expect(parseDelay('0')).toBeNull()
    expect(parseDelay('999ч')).toBeNull()
  })

  test('preview keeps one short line', async () => {
    expect(preview('Продолжай')).toBe('Продолжай')
    expect(preview('a\n b', 10)).toBe('a b')
    expect(preview('x'.repeat(40), 10)).toBe('xxxxxxxxx…')
  })
})

describe('send later', () => {
  test('holds the draft, counts down and sends it on time', async ($, on) => {
    const { clock, skip, store } = world(on, LIMITS)
    const { box, sent } = composer(on, 'Продолжай работу')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-30' })

    expect(box.text).toBe('')
    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe('Через 30 мин: «Продолжай работу»')
    expect(store['later:one']).toEqual([{ id: 1, text: 'Продолжай работу', dueAt: NOW + 30 * MIN, madeAt: NOW }])

    await skip(29 * MIN)
    expect(sent).toEqual([])

    await clock.advance(2 * MIN)
    expect(sent).toEqual(['Продолжай работу'])
    expect(store['later:one']).toBeUndefined()
    expect(await ui.find({ key: 'later' })).toBeDefined()
  })

  test('with an empty box the next message sent is held', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-other' })
    await ui.input({ key: 'later-custom', text: '1ч30м' })
    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe(
      'Напиши: уйдёт через 1 ч 30 мин',
    )

    const entered = await $.prompt.submit({ text: 'Проверь сборку', origin: { kind: 'composer' }, wait: false })
    expect(entered.drop).toBe('Всё в порядке. Отложено: отправлю через 1 ч 30 мин.')
    expect(sent).toEqual([])

    await skip(91 * MIN)
    expect(sent).toEqual(['Проверь сборку'])

    // Nothing is armed any more: the next message goes straight through.
    await $.prompt.submit({ text: 'Сразу', origin: { kind: 'composer' }, wait: false })
    expect(sent).toEqual(['Проверь сборку', 'Сразу'])
  })

  test('"После сброса" waits for the session window to reset', async ($, on) => {
    const { clock, skip } = world(on, LIMITS)
    const { sent } = composer(on, 'Дальше')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-reset' })
    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe('Через 2 ч 55 мин: «Дальше»')

    await skip(174 * MIN)
    expect(sent).toEqual([])
    await clock.advance(2 * MIN)
    expect(sent).toEqual(['Дальше'])
  })

  test('a spent limit pushes the message past its reset', async ($, on) => {
    const { skip } = world(on, [{ kind: 'five_hour', percentUsed: 100, resetsAt: '2026-10-16T20:00:00Z' }])
    const { sent } = composer(on, 'Дальше')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-30' })
    await skip(31 * MIN)

    expect(sent).toEqual([])
    await skip(160 * MIN)
    expect(sent).toEqual(['Дальше'])
  })

  test('called off, the text goes back to the box, after what is written there', async ($, on) => {
    world(on, LIMITS)
    const { box, sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    for (const args of ['1ч Раз\nи ещё', '2ч Два', '3ч Три', '4ч Четыре']) await $.command.run({ command: 'later', args, ...TYPED })

    await ui.press({ key: 'later-cancel-1' })
    expect(box.text).toBe('Раз\nи ещё')
    await ui.press({ key: 'later-cancel-2' })
    expect(box.text).toBe('Раз\nи ещё\n\nДва')

    box.text = ''
    expect((await $.command.run({ command: 'later', args: 'отмена', ...TYPED })).text).toBe('Отменено: 2. Текст вернул в поле.')
    expect(box.text).toBe('Три\n\nЧетыре')
    expect(sent).toEqual([])
  })

  test('with no box to take it, the text called off is written in the chat', async ($, on) => {
    world(on, LIMITS)
    let written = ''
    on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
    on('prompt.fill', () => ({ isFilled: false, text: '', cursor: 0 }))
    on('ui.log', ($, e) => {
      written = e.text
      return { value: undefined }
    })
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await $.command.run({ command: 'later', args: '1ч Раз', ...TYPED })
    await ui.press({ key: 'later-cancel-1' })
    expect(written).toMatch(/\nРаз$/)
  })

  test('cancel drops it, "Сейчас" sends at once', async ($, on) => {
    const { clock, skip, store } = world(on, LIMITS)
    const { box, sent } = composer(on, 'Раз')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-60' })
    await ui.press({ key: 'later-cancel-1' })
    expect(store['later:one']).toBeUndefined()
    await skip(61 * MIN)
    expect(sent).toEqual([])

    box.text = 'Два'
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-60' })
    await ui.press({ key: 'later-now-1' })
    await clock.settle()
    expect(sent).toEqual(['Два'])
  })

  test('survives a restart; one long overdue waits to be asked', async ($, on) => {
    const { clock, skip } = world(on, LIMITS, { 'later:one': { text: 'Старое', dueAt: NOW - 60 * MIN } })
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe('Не ушло вовремя: «Старое»')
    await skip(5 * MIN)
    expect(sent).toEqual([])

    await ui.press({ key: 'later-now-1' })
    await clock.settle()
    expect(sent).toEqual(['Старое'])
  })

  test('one still ahead after a restart goes out on time', async ($, on) => {
    const { skip } = world(on, LIMITS, { 'later:one': { text: 'Скоро', dueAt: NOW + 5 * MIN } })
    const { sent } = composer(on)
    await $.session.start(START)

    await skip(6 * MIN)
    expect(sent).toEqual(['Скоро'])
  })

  test('/later takes the time and the text', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)

    const ran = await $.command.run({ command: 'later', args: '2ч Запусти тесты', ...TYPED })
    expect(ran.text).toBe('Отложено: отправлю через 2 ч.')
    expect((await $.command.run({ command: 'later', args: 'когда-нибудь', ...TYPED })).text).toMatch(/^Не понял время/)

    await skip(121 * MIN)
    expect(sent).toEqual(['Запусти тесты'])
  })
})

// The week spent, the session window fresh: only the week's reset lets a message through.
const WEEK_SPENT: SessionRateLimit[] = [
  { kind: 'five_hour', percentUsed: 0, resetsAt: '2026-10-16T20:00:00Z' },
  { kind: 'seven_day', percentUsed: 100, resetsAt: '2026-10-19T23:00:00Z' },
]

describe('after the reset', () => {
  test('a spent week waits for the week, not the session window', async ($, on) => {
    const { skip, store } = world(on, WEEK_SPENT)
    const { sent } = composer(on, 'Дальше')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    expect((await ui.find({ key: 'later-reset' }))?.text).toBe('после сброса недели')
    await ui.press({ key: 'later-reset' })

    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe('Через 3 д 5 ч: «Дальше»')
    expect(store['later:one']).toEqual([{ id: 1, text: 'Дальше', dueAt: Date.parse('2026-10-19T23:01:00Z'), isReset: true, madeAt: NOW }])

    // The session window resets with the week still spent: nothing goes.
    await skip(3 * 60 * MIN)
    expect(sent).toEqual([])
  })

  test('/later сброс takes the week too', async ($, on) => {
    world(on, WEEK_SPENT)
    composer(on)
    await $.session.start(START)

    const ran = await $.command.run({ command: 'later', args: 'сброс Дальше', ...TYPED })
    expect(ran.text).toBe('Отложено: отправлю через 3 д 5 ч.')
  })

  test('with nothing spent it is the session window', async ($, on) => {
    world(on, LIMITS)
    composer(on)
    await $.session.start(START)

    const ran = await $.command.run({ command: 'later', args: 'сброс Дальше', ...TYPED })
    expect(ran.text).toBe('Отложено: отправлю через 2 ч 55 мин.')
  })

  test('both spent: the later of the two resets', async ($, on) => {
    world(on, [
      { kind: 'five_hour', percentUsed: 100, resetsAt: '2026-10-16T20:00:00Z' },
      { kind: 'seven_day', percentUsed: 100, resetsAt: '2026-10-19T23:00:00Z' },
    ])
    composer(on)
    await $.session.start(START)

    const ran = await $.command.run({ command: 'later', args: 'сброс Дальше', ...TYPED })
    expect(ran.text).toBe('Отложено: отправлю через 3 д 5 ч.')
  })
})

describe('several messages', () => {
  const LATER_ROWS = { type: 'Text', text: LATER_TEXT } as const

  test('one after another, each with its own time', async ($, on) => {
    const { store } = world(on, LIMITS)
    const { box } = composer(on, 'Первое')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-other' })
    await ui.input({ key: 'later-custom', text: '5ч5м' })
    expect(box.text).toBe('')

    box.text = 'Второе'
    expect((await ui.find({ key: 'later' }))?.text).toBe('Отложить ещё')
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-other' })
    await ui.input({ key: 'later-custom', text: '10ч10м' })

    expect((await ui.findAll(LATER_ROWS)).map(t => t.text)).toEqual(['Через 5 ч 5 мин: «Первое»', 'Через 10 ч 10 мин: «Второе»'])
    expect(store['later:one']).toEqual([
      { id: 1, text: 'Первое', dueAt: NOW + 305 * MIN, madeAt: NOW },
      { id: 2, text: 'Второе', dueAt: NOW + 610 * MIN, madeAt: NOW },
    ])
  })

  test('each goes out at its own time, soonest first', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const { box, sent } = composer(on, 'Через час')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-60' })
    box.text = 'Через полчаса'
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-30' })
    expect((await ui.findAll(LATER_ROWS)).map(t => t.text)).toEqual(['Через 30 мин: «Через полчаса»', 'Через 1 ч: «Через час»'])

    await skip(31 * MIN)
    expect(sent).toEqual(['Через полчаса'])
    expect((await ui.findAll(LATER_ROWS)).map(t => t.text)).toEqual(['Через 29 мин: «Через час»'])

    await skip(30 * MIN)
    expect(sent).toEqual(['Через полчаса', 'Через час'])
    expect((await ui.findAll(LATER_ROWS)).map(t => t.text)).toEqual([])
    expect((await ui.find({ key: 'later' }))?.text).toBe('Отложить')
  })

  test('held by a spent limit, they keep their order and go one by one', async ($, on) => {
    const { clock, skip } = world(on, [{ kind: 'five_hour', percentUsed: 100, resetsAt: '2026-10-16T20:00:00Z' }])
    const { sent } = composer(on)
    await $.session.start(START)

    await $.command.run({ command: 'later', args: '30 Раз', ...TYPED })
    expect((await $.command.run({ command: 'later', args: '1ч Два', ...TYPED })).text).toBe(
      'Отложено: отправлю через 1 ч. Всего: 2.',
    )

    await skip(31 * MIN)
    expect(sent).toEqual([])
    expect((await $.command.run({ command: 'later', args: '', ...TYPED })).text).toBe(
      'Отложено: 2\n• через 2 ч 24 мин — «Раз»\n• через 2 ч 24 мин — «Два»',
    )

    // 20:01:05: the first went on the tick at 20:01, the second waits for the next one.
    await skip(144 * MIN + 5_000)
    expect(sent).toEqual(['Раз'])
    await clock.advance(TICK)
    expect(sent).toEqual(['Раз', 'Два'])
  })

  test('pressed as its time comes, it still goes once', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await $.command.run({ command: 'later', args: '1ч Первое', ...TYPED })
    await $.command.run({ command: 'later', args: '1ч Второе', ...TYPED })

    await Promise.all([ui.press({ key: 'later-now-1' }), skip(61 * MIN)])
    await skip(5 * MIN)
    expect(sent.sort()).toEqual(['Второе', 'Первое'])
  })

  test('cancel takes one, the others stay; /later отмена takes all', async ($, on) => {
    const { store } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.command.run({ command: 'later', args: '30 Раз', ...TYPED })
    await $.command.run({ command: 'later', args: '1ч Два', ...TYPED })
    await $.command.run({ command: 'later', args: '2ч Три', ...TYPED })

    await ui.press({ key: 'later-cancel-2' })
    expect((await ui.findAll(LATER_ROWS)).map(t => t.text)).toEqual(['Через 30 мин: «Раз»', 'Через 2 ч: «Три»'])
    expect((store['later:one'] as unknown[]).length).toBe(2)

    expect((await $.command.run({ command: 'later', args: 'отмена', ...TYPED })).text).toBe('Отменено: 2. Текст вернул в поле.')
    expect((await ui.findAll(LATER_ROWS)).map(t => t.text)).toEqual([])
    expect(store['later:one']).toBeUndefined()
  })

  test('a list kept before a restart comes back whole', async ($, on) => {
    const { skip } = world(on, LIMITS, {
      'later:one': [
        { id: 4, text: 'Скоро', dueAt: NOW + 5 * MIN },
        { id: 7, text: 'Позже', dueAt: NOW + 20 * MIN },
      ],
    })
    const { sent } = composer(on)
    await $.session.start(START)

    await skip(6 * MIN)
    expect(sent).toEqual(['Скоро'])
    await skip(15 * MIN)
    expect(sent).toEqual(['Скоро', 'Позже'])
  })

  test('on the desktop the messages sit under the bars and the buttons', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    await $.command.run({ command: 'later', args: '30 Раз', ...TYPED })
    await $.command.run({ command: 'later', args: '1ч Два', ...TYPED })
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect(await queueRows(ui)).toEqual([
      { seen: ['30 мин', 'Раз'], card: [`Уйдёт ${formatAt(NOW + 30 * MIN, NOW)}`] },
      { seen: ['1 ч', 'Два'], card: [`Уйдёт ${formatAt(NOW + 60 * MIN, NOW)}`] },
    ])
    // The rows go from edge to edge, so the buttons line up on the right.
    const list = await ui.find({ key: 'later-list' })
    expect(list?.props.alignItems).toBe('stretch')
    expect(list?.props.width).toBe('100%')
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual([
      'compact',
      'later',
      'spent-toggle',
      'sleep',
      'settings',
      'later-now-1',
      'later-cancel-1',
      'later-now-2',
      'later-cancel-2',
    ])
  })

  test('a text too long for its row shows whole under the pointer', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    const long = 'Запусти тесты и собери отчёт по всем трём веткам'
    await $.command.run({ command: 'later', args: `2ч ${long}`, ...TYPED })
    const at = `Уйдёт ${formatAt(NOW + 120 * MIN, NOW)}`
    const look = async (bodyColumns: number) =>
      queueRows(await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns }, surface: 'desktop' }))
    expect(await look(80)).toEqual([{ seen: ['2 ч', long], card: [at] }])
    expect(await look(30)).toEqual([{ seen: ['2 ч', long], card: [at, long] }])
  })

  test('past five a button brings out the rest and folds them again', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    for (let i = 1; i <= 7; i += 1) await $.command.run({ command: 'later', args: `${i}ч Дело ${i}`, ...TYPED })
    for (const surface of ['desktop', 'terminal'] as const) {
      const ui = await $.ui.mount({ ...BAND, surface })
      const count = async () => (await ui.findAll({ type: 'Button' })).filter(({ key }) => /^later-now-/.test(key ?? '')).length
      expect(await count()).toBe(5)
      expect((await ui.find({ key: 'later-more' }))?.text).toBe('Ещё 2')
      await ui.press({ key: 'later-more' })
      expect(await count()).toBe(7)
      expect((await ui.find({ key: 'later-more' }))?.text).toBe('Свернуть')
      await ui.press({ key: 'later-more' })
      expect(await count()).toBe(5)
      await ui.unmount()
    }
  })
})

describe('a chain of resets', () => {
  test('each next message waits for the reset after the one before it', async ($, on) => {
    const { clock, skip } = world(on, LIMITS)
    const { box, sent } = composer(on, 'Первое')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    const rows = async () => (await ui.findAll({ type: 'Text', text: LATER_TEXT })).map(t => t.text)

    await ui.press({ key: 'later' })
    expect((await ui.find({ key: 'later-reset' }))?.text).toBe('после сброса')
    await ui.press({ key: 'later-reset' })

    box.text = 'Второе'
    await ui.press({ key: 'later' })
    expect((await ui.find({ key: 'later-reset' }))?.text).toBe('после 2-го сброса')
    await ui.press({ key: 'later-reset' })

    box.text = 'Третье'
    await ui.press({ key: 'later' })
    expect((await ui.find({ key: 'later-reset' }))?.text).toBe('после 3-го сброса')
    await ui.press({ key: 'later-reset' })

    expect(await rows()).toEqual([
      'Через 2 ч 55 мин: «Первое»',
      'После 2-го сброса: «Второе»',
      'После 3-го сброса: «Третье»',
    ])

    await skip(176 * MIN)
    expect(sent).toEqual(['Первое'])
    expect(await rows()).toEqual(['После следующего сброса: «Второе»', 'После 2-го сброса: «Третье»'])

    // The first message opened a new window: its reset is the second one's time.
    await clock.advance(5_000)
    await $.session.measure({
      context: { window: 200_000 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 3, resetsAt: '2026-10-17T01:00:00Z' }],
      changed: ['rateLimits'],
    })
    await clock.advance(TICK)
    expect(await rows()).toEqual(['Через 4 ч 58 мин: «Второе»', 'После 2-го сброса: «Третье»'])
  })

  test('a link cancelled hands its place to the next one', async ($, on) => {
    world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await $.command.run({ command: 'later', args: 'сброс Первое', ...TYPED })
    expect((await $.command.run({ command: 'later', args: 'сброс Второе', ...TYPED })).text).toBe(
      'Отложено: уйдёт после 2-го сброса. Всего: 2.',
    )
    await ui.press({ key: 'later-cancel-1' })

    expect((await ui.findAll({ type: 'Text', text: LATER_TEXT })).map(t => t.text)).toEqual([
      'Через 2 ч 55 мин: «Второе»',
    ])
  })
})

describe('once Claude is done', () => {
  const NEXT = 'later-next'

  test('offered while Claude works; goes after the turn, not into it', async ($, on) => {
    const { clock } = world(on, LIMITS)
    const { sent } = composer(on, 'Теперь тесты')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later' })
    expect(await ui.find({ key: NEXT })).toBeUndefined()
    await ui.press({ key: 'later-cancel' })

    await $.turn.start({ text: '', turnId: 'turn' })
    await ui.press({ key: 'later' })
    expect((await ui.find({ key: NEXT }))?.text).toBe('когда закончит')
    await ui.press({ key: NEXT })
    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe('Когда закончит: «Теперь тесты»')
    await clock.advance(MIN)
    expect(sent).toEqual([])

    await finish($)
    await clock.advance(2 * TICK)
    expect(sent).toEqual(['Теперь тесты'])
    expect(await ui.find({ type: 'Text', text: LATER_TEXT })).toBeUndefined()
  })

  test('several go one behind another, each after the turn of the one before', async ($, on) => {
    const { clock, store } = world(on, LIMITS)
    const { box, sent } = composer(on, 'Первое')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    const rows = async () => (await ui.findAll({ type: 'Text', text: LATER_TEXT })).map(t => t.text)

    await $.turn.start({ text: '', turnId: 'turn' })
    await ui.press({ key: 'later' })
    await ui.press({ key: NEXT })
    await ui.press({ key: 'later' })
    expect((await ui.find({ key: NEXT }))?.text).toBe('следом')
    await ui.press({ key: NEXT })
    expect((await ui.find({ type: 'Text', text: /^Напиши/ }))?.text).toBe('Напиши: уйдёт следом')
    expect((await say($, 'Второе')).drop).toBe('Всё в порядке. Отложено: уйдёт следом. Всего: 2.')

    expect(await rows()).toEqual(['Когда закончит: «Первое»', 'Следом: «Второе»'])
    expect(store['later:one']).toMatchObject([
      { id: 1, text: 'Первое', isNext: true },
      { id: 2, text: 'Второе', isNext: true },
    ])
    expect(box.text).toBe('')

    await finish($)
    await clock.advance(MIN)
    expect(sent).toEqual(['Первое'])
    expect(await rows()).toEqual(['Когда закончит: «Второе»'])

    await turn($)
    await clock.advance(MIN)
    expect(sent).toEqual(['Первое', 'Второе'])
  })

  test('/later потом; a turn stopped by hand is no end', async ($, on) => {
    const { clock } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)

    await $.turn.start({ text: '', turnId: 'turn' })
    expect((await $.command.run({ command: 'later', args: 'потом Дальше', ...TYPED })).text).toBe(
      'Отложено: уйдёт, когда закончит.',
    )
    expect((await $.command.run({ command: 'later', args: '', ...TYPED })).text).toBe('Отложено: 1\n• когда закончит — «Дальше»')
    await $.session.stop({ isTurnRunning: true, source: 'user' })
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'turn', reason: 'aborted' })
    await clock.advance(MIN)
    expect(sent).toEqual([])

    await say($, 'Иначе')
    await turn($)
    await clock.advance(MIN)
    expect(sent).toEqual(['Иначе', 'Дальше'])
  })

  test('shown above the messages that have a time', async ($, on) => {
    world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await $.turn.start({ text: '', turnId: 'turn' })

    for (const args of ['2ч Раз', 'потом Два', '30 Три']) await $.command.run({ command: 'later', args, ...TYPED })
    expect((await queueRows(ui)).map(row => row.seen)).toEqual([
      ['когда закончит', 'Два'],
      ['30 мин', 'Три'],
      ['2 ч', 'Раз'],
    ])
  })

  test('with Claude free already, there is nothing to wait for', async ($, on) => {
    const { clock } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    const working = await $.ui.mount({ ...BAND, props: { ...BAND.props, isWorking: true }, surface: 'desktop' })
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await $.command.run({ command: 'later', args: 'потом Раз', ...TYPED })).text).toBe('Claude свободен, отправляю.')
    await clock.advance(TICK)
    expect(sent).toEqual(['Раз'])

    // Picked while Claude worked, written once it was done.
    await $.turn.start({ text: '', turnId: 'turn' })
    await working.press({ key: 'later' })
    await working.press({ key: NEXT })
    expect(await working.find({ type: 'Text', text: /^Появится здесь/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Появится здесь/ })).toBeUndefined()
    await finish($)
    expect((await say($, 'Два')).drop).toBeUndefined()
    expect(sent).toEqual(['Раз', 'Два'])
    expect(await ui.find({ type: 'Text', text: /^Напиши/ })).toBeUndefined()
    expect(await ui.find({ key: 'later' })).toBeDefined()
  })

  test('ten seconds after the end, not at the next tick', async ($, on) => {
    const { clock } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.command.run({ command: 'later', args: 'потом Дальше', ...TYPED })

    await clock.advance(TICK + 1_000)
    await finish($)
    await clock.advance(9_000)
    expect(sent).toEqual([])
    await clock.advance(1_000)
    expect(sent).toEqual(['Дальше'])
  })

  test('waits for the work left in the background, but not for a server left on', async ($, on) => {
    const { clock, skip } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.command.run({ command: 'later', args: 'потом Раз', ...TYPED })
    await $.command.run({ command: 'later', args: 'потом Два', ...TYPED })
    await $.command.run({ command: 'later', args: 'потом Три', ...TYPED })

    // A render: its end brings Claude back, and the turn that follows is the last.
    await finish($, { reply: 'Рендер идёт, жду.', tasks: [{ type: 'shell' }] })
    await skip(50 * MIN)
    expect(sent).toEqual([])
    await turn($)
    await clock.advance(MIN)
    expect(sent).toEqual(['Раз'])

    // A server never ends: past an hour it is not waited for.
    await turn($, { reply: 'Плеер открыт.', tasks: [{ type: 'shell' }] })
    await skip(59 * MIN)
    expect(sent).toEqual(['Раз'])
    await skip(2 * MIN)
    expect(sent).toEqual(['Раз', 'Два'])

    // A helper or a wakeup of its own always brings it back.
    await turn($, { reply: 'Проверю утром.', crons: [{ recurring: false }] })
    await skip(180 * MIN)
    expect(sent).toEqual(['Раз', 'Два'])
  })

  test('not while something waits for the person', async ($, on) => {
    const { clock, session } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.command.run({ command: 'later', args: 'потом Дальше', ...TYPED })

    await finish($)
    session.status = 'waiting'
    await clock.advance(MIN)
    expect(sent).toEqual([])
    session.status = 'idle'
    await clock.advance(MIN)
    expect(sent).toEqual(['Дальше'])
  })

  test('a limit in the middle is waited out first, with no switch turned on', async ($, on) => {
    const { clock, skip } = world(on, SPENT_SESSION)
    const { sent } = composer(on)
    await $.session.start(START)
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.command.run({ command: 'later', args: 'потом Дальше', ...TYPED })
    await $.classic.StopFailure({ error: 'rate_limit' })
    await skip(174 * MIN)
    expect(sent).toEqual([])
    await skip(2 * MIN)
    expect(sent).toEqual(['Лимит сбросился. Продолжай с того места, где остановился.'])

    await turn($)
    await clock.advance(MIN)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toBe('Дальше')
  })

  test('kept over a restart, for the next time Claude is done', async ($, on) => {
    const { clock } = world(on, LIMITS, { 'later:one': [{ id: 3, text: 'Дальше', dueAt: Number.MAX_SAFE_INTEGER, isNext: true }] })
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await clock.advance(MIN)
    expect(sent).toEqual([])
    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe('Когда закончит: «Дальше»')
    await turn($)
    await clock.advance(MIN)
    expect(sent).toEqual(['Дальше'])
  })

  test('at night ГОТОВО is the end, whatever still runs', async ($, on) => {
    const { clock } = world(on, LIMITS, modes({ away: ASLEEP }))
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await $.turn.start({ text: '', turnId: 'turn' })
    await $.command.run({ command: 'later', args: 'потом Дальше', ...TYPED })

    await finish($, { reply: 'Ролик готов.\n\nГОТОВО', tasks: [{ type: 'shell' }] })
    expect((await ui.find({ type: 'Text', text: /^Без тебя/ }))?.text).toBe('Без тебя: готово')
    await clock.advance(MIN)
    expect(sent).toEqual(['Дальше'])

    // The next task is under way: the last one's ГОТОВО no longer stands for it.
    await $.turn.start({ text: '', turnId: 'turn' })
    expect((await ui.find({ type: 'Text', text: /^Без тебя/ }))?.text).toBe('Без тебя: 1 задание')
  })
})

// After Stop the engine refuses what a mod sends by itself, until the person
// has sent something with their own hand.
describe('what an audit found', () => {
  test('due while Claude works, it stays on the list until the turn is over', async ($, on) => {
    const { skip, session, store } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    await $.command.run({ command: 'later', args: '30 Проверь сборку', ...TYPED })
    session.status = 'busy'
    await skip(40 * MIN)
    expect(sent).toEqual([])
    expect(store['later:one']).toHaveLength(1)
    session.status = 'idle'
    await skip(MIN)
    expect(sent).toEqual(['Проверь сборку'])
  })

  test('a new window at the same percent is noticed', async ($, on) => {
    const { skip, usage } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await skip(180 * MIN)
    expect(await ui.find({ type: 'Text', text: 'Сессия: лимит обновился' })).toBeDefined()
    usage.rateLimits = LIMITS.map(limit => (limit.kind === 'five_hour' ? { ...limit, resetsAt: '2026-10-17T01:06:00Z' } : limit))
    await skip(MIN)
    expect((await ui.find({ type: 'Text', text: /^Сессия/ }))?.text).toBe('Сессия: 8%, сброс через 4 ч 59 мин')
  })

  test('one not sent in time holds nobody up behind it', async ($, on) => {
    const { skip, usage } = world(on, LIMITS, {
      'later:one': [
        { id: 1, text: 'Раз', dueAt: NOW - 60 * MIN, isReset: true },
        { id: 2, text: 'Два', dueAt: Number.MAX_SAFE_INTEGER, isReset: true, waitsFor: 1 },
      ],
    })
    const { sent } = composer(on)
    await $.session.start(START)
    await $.session.measure({ context: FILLED, rateLimits: LIMITS, changed: ['rateLimits'] })
    await $.command.run({ command: 'later', args: 'сброс Три', ...TYPED })
    await skip(MIN)
    await skip(180 * MIN)
    expect(sent).toEqual(['Два'])
    usage.rateLimits = LIMITS.map(limit => (limit.kind === 'five_hour' ? { ...limit, resetsAt: '2026-10-17T01:06:00Z' } : limit))
    await skip(MIN)
    await skip(302 * MIN)
    expect(sent).toEqual(['Два', 'Три'])
  })

  test('/later takes a wait of several words and leaves the text as it was', async ($, on) => {
    const { store } = world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    for (const args of ['2 ч Запусти\nтесты', '30 мин Раз', '1 час 30 мин Два', '2 мы пошли']) await $.command.run({ command: 'later', args, ...TYPED })
    expect((store['later:one'] as { text: string; dueAt: number }[]).map(({ text, dueAt }) => [text, (dueAt - NOW) / MIN])).toEqual([
      ['мы пошли', 2],
      ['Раз', 30],
      ['Два', 90],
      ['Запусти\nтесты', 120],
    ])
    expect(await $.command.run({ command: 'later', args: '2ч /compact', ...TYPED })).toEqual({ text: 'Команду отложить нельзя.' })
  })

  test('a double click puts one message off; a pasted text is left to be sent by hand', async ($, on) => {
    const { store } = world(on, LIMITS)
    const { box } = composer(on, 'Проверь')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await ui.press({ key: 'later' })
    await Promise.all([ui.press({ key: 'later-30' }), ui.press({ key: 'later-30' }).catch(() => undefined)])
    expect(store['later:one']).toHaveLength(1)

    box.text = 'Смотри [Pasted text #1 +29 lines]'
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-30' })
    expect(await ui.find({ type: 'Text', text: 'Нажми Enter: уйдёт через 30 мин' })).toBeDefined()
    expect(box.text).toMatch(/Pasted text/)
  })

  test('what an old chat kept is deleted after a month', async ($, on) => {
    const { store } = world(on, LIMITS, { 'mode:old': { at: NOW - 31 * 1440 * MIN, night: null }, 'mode:new': { at: NOW - MIN, night: null } })
    await $.session.start(START)
    expect(Object.keys(store).filter(key => key.startsWith('mode:'))).toEqual(['mode:new'])
  })
})

describe('pictures', () => {
  const IMAGES = 'C:/Temp/claude/ab12/one/images'
  const LATER = `${IMAGES}/later-${NOW}`
  const LINE = (path: string) => `[Скриншот к этому сообщению, открой его: ${path}]`
  // The folder the engine writes pictures to, as it is when a message comes.
  function pictures(on: On, names: readonly string[], mtimeMs = NOW) {
    const files = new Map(names.map(name => [`${IMAGES}/${name}`, mtimeMs]))
    const dirs: Record<string, string[]> = { 'C:/Temp': ['claude', 'other'], 'C:/Temp/claude': ['cd34', 'ab12'] }
    on('env.get', ($, e) => ({ value: e.name === 'TEMP' ? 'C:/Temp' : undefined }))
    on('fs.list', ($, e) => {
      const path = String(e.path).replaceAll('\\', '/')
      const found = path === IMAGES ? [...files.keys()].map(file => file.slice(IMAGES.length + 1)) : dirs[path]
      if (found === undefined) throw new Error('ENOENT')
      return { value: found.map(name => ({ name, kind: path === IMAGES ? 'file' : 'dir', size: 0, mtimeMs: 0, isLink: false })) } as never
    })
    on('fs.stat', ($, e) => {
      const at = files.get(String(e.path).replaceAll('\\', '/'))
      if (at === undefined) throw new Error('ENOENT')
      return { value: { kind: 'file', size: 1, mtimeMs: at, isLink: false } } as never
    })
    on('fs.read', () => ({ value: { base64: 'AA==' } }) as never)
    on('fs.write', ($, e) => {
      files.set(String(e.path).replaceAll('\\', '/'), NOW)
      return { value: undefined } as never
    })
    return files
  }
  const picture = ($: Engine, text = '', count = 1) =>
    $.prompt.submit({ text, attachments: Array.from({ length: count }, () => ({ type: 'image' as const })), origin: { kind: 'composer' }, wait: false })

  test('sent after a wait was picked, they go with the message', async ($, on) => {
    const { skip } = world(on, LIMITS)
    pictures(on, ['1.png', '2.png', '3.png'])
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-30' })

    expect((await picture($, 'Поправь как тут', 2)).drop).toBe('Всё в порядке. Отложено: отправлю через 30 мин.')
    expect((await queueRows(ui)).map(row => row.seen)).toEqual([['30 мин', 'Поправь как тут', '+ 2 скриншота']])
    await skip(31 * MIN)
    expect(sent).toEqual([`Поправь как тут\n\n${LINE(`${LATER}-2.png`)}\n${LINE(`${LATER}-3.png`)}`])
  })

  test('left in the box by a pick, it follows its message with one more Enter', async ($, on) => {
    const { skip } = world(on, LIMITS)
    pictures(on, ['1.png'])
    const { sent } = composer(on, 'Поправь как тут')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-30' })
    expect((await queueRows(ui)).map(row => row.seen)).toEqual([['30 мин', 'Поправь как тут']])
    expect(await ui.find({ type: 'Text', text: /^Был скриншот/ })).toBeDefined()

    expect((await picture($)).drop).toMatch(/^Всё в порядке.* Скриншот добавлен к «.+ \+ скриншот», через .+\.$/)
    expect(await ui.find({ type: 'Text', text: /^Был скриншот/ })).toBeUndefined()
    await skip(31 * MIN)
    expect(sent).toEqual([`Поправь как тут\n\n${LINE(`${LATER}-1.png`)}`])
  })

  test('minutes later a picture is a message of its own', async ($, on) => {
    const { skip } = world(on, LIMITS)
    pictures(on, ['1.png'], NOW + 5 * MIN)
    composer(on, 'Поправь как тут')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-30' })
    await skip(5 * MIN)

    expect((await picture($)).drop).toBeUndefined()
  })

  test('one that is gone by then is spoken of, not sent', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const files = pictures(on, ['1.png'])
    const { sent } = composer(on)
    await $.session.start(START)
    await $.command.run({ command: 'later', args: '30', ...TYPED })
    await picture($, 'Поправь')
    files.clear()
    await skip(31 * MIN)
    expect(sent).toEqual(['Поправь\n\n[К этому сообщению был скриншот, но он не сохранился]'])
  })

  test('not to be found, the text is held and the person is told', async ($, on) => {
    world(on, LIMITS)
    pictures(on, ['1.png'], NOW - 10 * MIN)
    composer(on)
    await $.session.start(START)
    await $.command.run({ command: 'later', args: '30', ...TYPED })
    expect((await picture($, 'Поправь')).drop).toMatch(/Сохранил не все вложения/)
  })
})

describe('after Stop', () => {
  const STOPPED = /^Не уйдёт, пока/

  test('a draft is left for the person to send, and then goes on time', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const { box, sent } = composer(on, 'Собери обложку')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    await $.session.stop({ isTurnRunning: true, source: 'user' })
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-60' })
    expect(box.text).toBe('Собери обложку')
    expect((await ui.find({ type: 'Text', text: /^Нажми Enter/ }))?.text).toBe('Нажми Enter: уйдёт через 1 ч')

    expect((await say($, box.text)).drop).toBe('Всё в порядке. Отложено: отправлю через 1 ч.')
    expect(await ui.find({ type: 'Text', text: STOPPED })).toBeUndefined()
    await skip(61 * MIN)
    expect(sent).toEqual(['Собери обложку'])
  })

  test('what was put off before it says it will not go, and waits for a press', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await $.command.run({ command: 'later', args: '1ч Собери обложку', ...TYPED })
    await $.command.run({ command: 'later', args: '2ч Проверь звук', ...TYPED })
    expect(await ui.find({ type: 'Text', text: STOPPED })).toBeUndefined()

    await $.session.stop({ isTurnRunning: true, source: 'user' })
    expect(await ui.find({ type: 'Text', text: STOPPED })).toBeDefined()
    await skip(61 * MIN)
    expect(sent).toEqual([])
    expect((await queueRows(ui))[0]).toEqual({ seen: ['не ушло', 'Собери обложку'], card: ['Не ушло вовремя'] })

    // The press is the person's own word: the rest goes by itself again.
    await ui.press({ key: 'later-now-1' })
    expect(await ui.find({ type: 'Text', text: STOPPED })).toBeUndefined()
    await skip(61 * MIN)
    expect(sent).toEqual(['Собери обложку', 'Проверь звук'])
  })

  test('the person’s own word lifts it', async ($, on) => {
    const { skip } = world(on, LIMITS)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await $.command.run({ command: 'later', args: '1ч Собери обложку', ...TYPED })

    await $.session.stop({ isTurnRunning: true, source: 'user' })
    await say($, 'Сделай иначе')
    expect(await ui.find({ type: 'Text', text: STOPPED })).toBeUndefined()
    await skip(61 * MIN)
    expect(sent).toEqual(['Сделай иначе', 'Собери обложку'])
  })
})

// Both windows read one queue from the store; the other one is played by what
// it leaves there.
describe('the same chat open in two windows', () => {
  const WAITING = { 'later:one': [{ id: 1, text: 'Собери отчёт', dueAt: NOW + 30 * MIN, madeAt: NOW - MIN }] }

  test('what the other window has sent does not go again', async ($, on) => {
    const { skip, store } = world(on, LIMITS, WAITING)
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: LATER_TEXT })).toBeDefined()

    store.claims = [`1@${NOW - MIN}`]
    await skip(31 * MIN)
    expect(sent).toEqual([])
    expect(await ui.find({ type: 'Text', text: LATER_TEXT })).toBeUndefined()
  })

  test('nor by «Сейчас», which says why', async ($, on) => {
    const { toasts } = world(on, LIMITS, { ...WAITING, claims: [`1@${NOW - MIN}`] })
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later-now-1' })
    expect(sent).toEqual([])
    expect(toasts).toEqual(['Уже отправлено или отменено'])
  })

  test('sent or called off here, it is written down for the other one', async ($, on) => {
    const { skip, store } = world(on, LIMITS, {
      'later:one': [...WAITING['later:one'], { id: 2, text: 'Лишнее', dueAt: NOW + 60 * MIN, madeAt: NOW }],
    })
    const { sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'later-cancel-2' })
    await skip(31 * MIN)
    expect(sent).toEqual(['Собери отчёт'])
    expect(store.claims).toEqual([`2@${NOW}`, `1@${NOW - MIN}`])
  })

  test('one that failed to go can still be sent by a press', async ($, on) => {
    const { skip } = world(on, LIMITS, WAITING)
    let isRefused = true
    const sent: string[] = []
    on('prompt.submit', ($, e) => {
      if (isRefused) return { drop: 'не сейчас' }
      sent.push(e.text)
      return { text: e.text }
    })
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await skip(31 * MIN)
    expect((await ui.find({ type: 'Text', text: LATER_TEXT }))?.text).toBe('Не ушло вовремя: «Собери отчёт»')

    isRefused = false
    await ui.press({ key: 'later-now-1' })
    expect(sent).toEqual(['Собери отчёт'])
  })

  test('a store out of reach stops no message', async ($, on) => {
    const { skip } = world(on, LIMITS, { ...WAITING, claims: LOCKED })
    const { sent } = composer(on)
    await $.session.start(START)
    await skip(31 * MIN)
    expect(sent).toEqual(['Собери отчёт'])
  })

  test('the work goes on after a limit in one of them only', async ($, on) => {
    const resume = { at: NOW + 10 * MIN, why: 'limit', madeAt: NOW - MIN }
    const { skip, store } = world(on, LIMITS, { 'mode:one': { ...modes({ away: ASLEEP })['mode:one'], resume } })
    const { sent } = composer(on)
    await $.session.start(START)
    store.claims = [`resume:one@${NOW - MIN}`]
    await skip(11 * MIN)
    expect(sent).toEqual([])
  })

  test('here, when the other one has not', async ($, on) => {
    const resume = { at: NOW + 10 * MIN, why: 'limit', madeAt: NOW - MIN }
    const { skip, store } = world(on, LIMITS, { 'mode:one': { ...modes({ away: ASLEEP })['mode:one'], resume } })
    const { sent } = composer(on)
    await $.session.start(START)
    await skip(11 * MIN)
    expect(sent).toEqual(['Лимит сбросился. Продолжай с того места, где остановился.'])
    expect(store.claims).toEqual([`resume:one@${NOW - MIN}`])
  })
})
