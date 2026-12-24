import { describe, expect } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'

import { formatMany, formatRatio } from '../hooks/format'
import { isUntold, ratioOf, record, sizeOf, tokensOf, usualOf } from '../hooks/spend'
import type { Limit, Spent } from '../types'
import { BAND, FILLED, LIMITS, MIN, NOW, START, test, TICK, world } from './world'

const HOUR = 60 * MIN
const WEEK = 7 * 24 * HOUR
const RESET = Date.parse('2026-10-16T20:00:00Z')
const WEEK_RESET = Date.parse('2026-10-19T23:00:00Z')
const at = (five: number, week = 5): Limit[] => [
  { kind: 'five_hour', percentUsed: five, resetsAt: new Date(RESET).toISOString() },
  { kind: 'seven_day', percentUsed: week, resetsAt: new Date(WEEK_RESET).toISOString() },
]
// A window gone by, the i-th before the present one, whose whole limit is `usd`.
const past = (i: number, usd: number, more: Partial<Spent> = {}): Spent => ({
  kind: 'five_hour', resetsAt: RESET - i * 6 * HOUR, week: WEEK_RESET, from: 0, to: 100, usd, tokens: usd * 1e6, fresh: usd * 4e4, ...more,
})
const present = (usd: number, to: number, more: Partial<Spent> = {}): Spent => past(0, (usd * to) / 100, { to, ...more })
const more = (usd: number) => ({ usd, tokens: usd * 1e6, fresh: usd * 4e4 })

describe('what was spent of a limit', () => {
  test('is counted from the first reading of its window, for the session and the week', async () => {
    const first = record([], at(10), more(3), NOW)
    expect(first).toMatchObject([{ kind: 'five_hour', from: 10, to: 10, usd: 0 }, { kind: 'seven_day', from: 5, to: 5, usd: 0 }])

    const [five, week] = record(record(first, at(20), more(3), NOW), at(40, 9), more(6), NOW)
    expect(five).toMatchObject({ from: 10, to: 40, usd: 9, tokens: 9e6 })
    expect(week).toMatchObject({ from: 5, to: 9, usd: 9 })
    expect(sizeOf(five!)).toBe(30)
    expect(sizeOf(week!)).toBeNull() // four percent tell little
  })

  test('a new window, another account and a limit raised midway are counted apart', async () => {
    const list = record([present(30, 50)], at(50), more(1), NOW)
    const later = at(1).map(limit => (limit.kind === 'five_hour' ? { ...limit, resetsAt: new Date(RESET + 5 * HOUR).toISOString() } : limit))
    expect(record(list, later, more(1), NOW).filter(({ kind }) => kind === 'five_hour').map(({ to }) => to)).toEqual([1, 50])
    expect(record(list, at(25), more(1), NOW).filter(({ kind }) => kind === 'five_hour').map(({ from, to }) => [from, to])).toEqual([[25, 25], [0, 50]])
    // A reading a little behind the others is no raise; what runs over 100% is not counted.
    expect(record(list, at(47), more(1), NOW)[0]).toMatchObject({ to: 50 })
    expect(record([present(30, 100)], at(100), more(5), NOW)[0]).toMatchObject({ usd: 30 })
  })

  test('tokens gone and left go by what a percent has taken', async () => {
    expect(tokensOf(past(0, 30, { from: 20, to: 50, tokens: 30e6, fresh: 3e6 }))).toEqual({ gone: 50e6, left: 50e6, fresh: 0.1 })
    expect(tokensOf(past(0, 1, { from: 20, to: 22 }))).toBeNull()
  })

  test('numbers in words', async () => {
    expect([850_000, 999_600, 5_300_000, 48_200_000, 1_240_000_000].map(formatMany)).toEqual(['850 тыс.', '1 млн', '5,3 млн', '48 млн', '1,2 млрд'])
    expect([1.9, 2, 5, 0.5, 0.4].map(formatRatio)).toEqual(['в 1,9 раза больше обычного', 'в 2 раза больше обычного', 'в 5 раз больше обычного', 'в 2 раза меньше обычного', 'в 2,5 раза меньше обычного'])
  })
})

describe('the size of a limit', () => {
  const USUAL = [past(1, 31), past(2, 29), past(3, 34), past(4, 30)]

  test('is compared with the windows before it, of the same account', async () => {
    const now = present(60, 40)
    expect(usualOf([now, ...USUAL], now)).toBe(30.5)
    expect(ratioOf([now, ...USUAL], now)).toBe(60 / 30.5)
    // Two windows are too few, and another account's do not count.
    expect(ratioOf([now, ...USUAL.slice(0, 2)], now)).toBeNull()
    expect(ratioOf([now, ...USUAL.map(each => ({ ...each, week: WEEK_RESET + 40 * HOUR }))], now)).toBeNull()
    // The week before resets at the same hour.
    const week = present(500, 30, { kind: 'seven_day', resetsAt: WEEK_RESET })
    expect(ratioOf([week, past(0, 250, { kind: 'seven_day', resetsAt: WEEK_RESET - WEEK, week: WEEK_RESET - WEEK })], week)).toBe(2)
  })

  test('a change is told once, and so is the way back', async () => {
    const news = (list: Spent[]) => isUntold(list, list[0]!)
    expect(news([present(33, 60), ...USUAL])).toBe(false)
    expect(news([present(42, 60), ...USUAL])).toBe(false) // as it comes out now and then
    expect(news([present(60, 10), ...USUAL])).toBe(false) // too early to say
    expect(news([present(60, 40), ...USUAL])).toBe(true)
    expect(news([present(60, 40, { told: 'more' }), ...USUAL])).toBe(false)
    expect(news([present(61, 40), past(1, 60, { told: 'more' }), ...USUAL.map((each, i) => ({ ...each, resetsAt: past(i + 2, 0).resetsAt }))])).toBe(false)
    const raised = Array.from({ length: 8 }, (_, i) => past(i + 1, 60, i === 7 ? { told: 'more' as const } : {}))
    expect(news([present(30, 40), ...raised, ...USUAL])).toBe(true)
  })
})

describe('the spending on the screen', () => {
  const USUAL = [past(1, 31), past(2, 29), past(3, 34)]
  const cost = ($: Engine, usd: number, percent: number) =>
    $.session.measure({ context: { window: 200_000 }, rateLimits: at(percent) as SessionRateLimit[], cost: { usd }, changed: ['cost', 'rateLimits'] })
  const spend = (on: On, stored: Record<string, unknown> = {}) => {
    const all = world(on, at(10) as SessionRateLimit[], stored)
    const answer = { input_tokens: 0, cache_read_input_tokens: 2_900_000, cache_creation_input_tokens: 80_000, output_tokens: 20_000, model: 'claude-opus-5-6' }
    on('turn.step', async function* ($, e) {
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: answer }
    })
    return all
  }
  const step = async ($: Engine) => {
    const stream = $.turn.step({ turnId: 'turn', index: 0, model: 'claude-opus-5-6', messageCount: 1 })
    for await (const _ of stream) void _
  }

  test('grows with every reply, says the limit has changed and stops saying it', async ($, on) => {
    const { clock, store, usage } = spend(on, { spent: [present(60, 10, { from: 10, usd: 0, tokens: 0, fresh: 0 }), ...USUAL] })
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const lines = async () => (await ui.findAll({ type: 'Text' })).map(({ text }) => text)

    await cost($, 100, 10) // a chat opened again brings what it cost before
    for (const i of [1, 2, 3, 4]) {
      usage.rateLimits = at(10 + i * 5) as SessionRateLimit[]
      await step($)
      await cost($, 100 + i * 3, 10 + i * 5)
      await clock.advance(TICK)
    }
    expect((store.spent as Spent[])[0]).toMatchObject({ from: 10, to: 30, usd: 12, tokens: 12e6 })

    expect(await lines()).toContain('Похоже, лимит изменился: сессия в 1,9 раза больше обычного')
    await ui.press({ key: 'spent-toggle' })
    expect(await lines()).toEqual(expect.arrayContaining([
      '≈\u00a018\u00a0млн',
      'осталось 42\u00a0млн',
      'лимит ×1,9',
      'Весь лимит ≈ 60 $ по ценам API',
      'Обычно ≈ 31 $',
      'Чистые за сессию',
      '≈\u00a0600\u00a0тыс.',
      '3%',
      'Повторные за сессию',
      '≈\u00a017\u00a0млн',
      '97%',
    ]))
    expect((await ui.findAll({ type: 'Svg' })).map(svg => svg.props.alt)).toContain('Весь лимит по порядку: 34 $, 29 $, 31 $, 60 $')
    await ui.press({ key: 'spent-seen' })
    expect((await lines()).some(line => line.startsWith('Похоже'))).toBe(false)
    expect((store.spent as Spent[])[0]).toMatchObject({ told: 'more' })
    await ui.press({ key: 'spent-toggle' })
    expect((await lines()).some(line => line.startsWith('осталось'))).toBe(false)
  })

  test('till there is something to compare with it draws no columns and says when it will', async ($, on) => {
    world(on, at(40, 30) as SessionRateLimit[], {
      spent: [present(60, 40), past(1, 11, { from: 80 }), past(2, 31), present(500, 30, { kind: 'seven_day', resetsAt: WEEK_RESET })],
    })
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'spent-toggle' })
    const lines = (await ui.findAll({ type: 'Text' })).map(({ text }) => text)
    // The window counted from 80% on missed too much to be compared with.
    expect(lines).toEqual(expect.arrayContaining(['Сравню с прошлыми через 2 окна', 'Сравню с прошлой, когда эта закончится']))
    expect((await ui.findAll({ type: 'Svg' })).some(svg => /^Весь лимит/.test(String(svg.props.alt)))).toBe(false)
  })

  test('tells new tokens from the ones read over again, of the week and the session', async ($, on) => {
    world(on, at(40, 30) as SessionRateLimit[], {
      spent: [present(60, 40, { tokens: 50e6, fresh: 2e6 }), present(500, 30, { kind: 'seven_day', resetsAt: WEEK_RESET, tokens: 800e6, fresh: 40e6 })],
    })
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'spent-toggle' })
    const lines = (await ui.findAll({ type: 'Text' })).map(({ text }) => text)
    expect(lines.slice(lines.indexOf('Чистые за неделю'))).toEqual([
      'Чистые за неделю', '≈\u00a040\u00a0млн', '5%', 'за сессию 2\u00a0млн', 'Новое для Claude', 'Что прочитал и написал',
      'Повторные за неделю', '≈\u00a0760\u00a0млн', '95%', 'за сессию 48\u00a0млн', 'Claude перечитывает чат', 'Раз в 10 дешевле чистых',
    ])
  })

  test('the terminal says it in a line for each limit and one for the kinds', async ($, on) => {
    world(on, at(40) as SessionRateLimit[], { spent: [present(33, 40), ...USUAL] })
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await ui.press({ key: 'spent-toggle' })
    expect(await ui.find({ type: 'Text', text: 'Токены за сессию: ≈\u00a013\u00a0млн, осталось 20\u00a0млн, обычно ≈ 31 $' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Чистые за сессию: ≈\u00a0528\u00a0тыс. (4%), повторные за сессию: ≈\u00a013\u00a0млн (96%)' })).toBeDefined()
  })

  test('with nothing counted yet it says so', async ($, on) => {
    world(on, LIMITS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'spent-toggle' })
    expect(await ui.find({ type: 'Text', text: /^Начал считать/ })).toBeDefined()
  })

  test('without a subscription there is no button', async ($, on) => {
    world(on, [], {}, FILLED)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await ui.find({ key: 'later' })).toBeDefined()
    expect(await ui.find({ key: 'spent-toggle' })).toBeUndefined()
  })
})
