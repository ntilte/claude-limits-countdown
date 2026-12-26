import { describe, expect } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'

import type { Reading } from '../types'
import { formatAt, formatIn, formatLeft, formatTokens } from '../hooks/format'
import { BAND, composer, FILLED, LIMITS, MIN, NOW, say, START, test, TICK, wordsOf, world } from './world'

const SUMMARY = [{ role: 'user' as const, text: 'Сводка разговора', toolUses: [] }]
const SURFACES = ['terminal'] as const
const LIMIT_TEXT = /^(Сессия|Неделя)/

describe('formatLeft', () => {
  test('days and hours past a day, hours and minutes under it', async () => {
    expect(formatLeft((3 * 24 * 60 + 5 * 60 + 54) * MIN)).toBe('3 д 5 ч')
    expect(formatLeft(2 * 24 * 60 * MIN)).toBe('2 д')
    expect(formatLeft((2 * 60 + 54) * MIN)).toBe('2 ч 54 мин')
    expect(formatLeft(3 * 60 * MIN)).toBe('3 ч')
    expect(formatLeft(45 * MIN + 30_000)).toBe('45 мин')
    expect(formatLeft(30_000)).toBe('меньше минуты')
    expect(formatIn(45 * MIN)).toBe('через 45 мин')
    expect(formatIn(30_000)).toBe('меньше чем через минуту')
  })
})

describe('formatAt', () => {
  test('the hour today and tomorrow, the day within a week, else the date', async () => {
    const at = (day: number, hour: number, minute = 0, second = 0) => new Date(2026, 11, day, hour, minute, second).getTime()
    const now = at(26, 13, 5) // a Saturday, by the clock of whatever computer this is
    expect(formatAt(at(26, 14, 30), now)).toBe('в 14:30')
    expect(formatAt(at(26, 14, 29, 59), now)).toBe('в 14:30')
    expect(formatAt(at(27, 2, 10), now)).toBe('завтра в 2:10')
    expect(formatAt(at(29, 9, 5), now)).toBe('во вторник в 9:05')
    expect(formatAt(at(30, 5, 45), now)).toBe('в среду в 5:45')
    expect(formatAt(at(33, 5, 45), now)).toBe('2.01 в 5:45')
  })
})

describe('formatTokens', () => {
  test('thousands as k, millions as M', async () => {
    expect(formatTokens(640)).toBe('640')
    expect(formatTokens(120_400)).toBe('120k')
    expect(formatTokens(999_700)).toBe('1M')
    expect(formatTokens(1_000_000)).toBe('1M')
    expect(formatTokens(1_250_000)).toBe('1.3M')
  })
})

describe('colours', () => {
  test('a window near its limit turns yellow, then red', async ($, on) => {
    world(on, [
      { kind: 'five_hour', percentUsed: 92, resetsAt: '2026-10-16T20:00:00Z' },
      { kind: 'seven_day', percentUsed: 80, resetsAt: '2026-10-19T23:00:00Z' },
    ], {}, { tokens: 960_000, window: 1_000_000, percent: 96 })
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    const colors = async () => (await ui.findAll({ type: 'Text', text: /^(Сессия|Неделя|Контекст)/ })).map(t => t.props.color)
    expect(await colors()).toEqual(['error', 'warning', 'error'])
  })

  test('a reset window is green', async ($, on) => {
    const { skip } = world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await skip(3 * 60 * MIN)

    expect((await ui.find({ type: 'Text', text: /^Сессия/ }))?.props.color).toBe('success')
  })
})

describe('band', () => {
  test('shows the session first, then the week, as time left', async ($, on) => {
    world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, surface })
      const lines = (await ui.findAll({ type: 'Text', text: LIMIT_TEXT })).map(t => t.text)
      expect(lines).toEqual([
        'Сессия: 8%, сброс через 2 ч 54 мин',
        'Неделя: 5%, сброс через 3 д 5 ч',
      ])
    }
  })

  test('counts down as the clock ticks', async ($, on) => {
    const { skip } = world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await skip(6 * MIN)

    expect((await ui.find({ type: 'Text', text: /Сессия/ }))?.text).toBe(
      'Сессия: 8%, сброс через 2 ч 48 мин',
    )
  })

  test('a fresh session starts from the last reading kept', async ($, on) => {
    world(on, [], { limits: LIMITS })
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /Неделя/ }))?.text).toBe(
      'Неделя: 5%, сброс через 3 д 5 ч',
    )
  })

  test('a window whose reset has passed says so', async ($, on) => {
    const { skip } = world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await skip(3 * 60 * MIN)

    expect((await ui.find({ type: 'Text', text: /Сессия/ }))?.text).toBe('Сессия: лимит обновился')
  })

  test('a new reading replaces the old one', async ($, on) => {
    world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    await $.session.measure({
      context: { window: 200_000 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 12, resetsAt: '2026-10-16T20:00:00Z' }],
      changed: ['rateLimits'],
    })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    const lines = (await ui.findAll({ type: 'Text', text: LIMIT_TEXT })).map(t => t.text)
    expect(lines).toEqual(['Сессия: 12%, сброс через 2 ч 54 мин'])
  })
})

describe('sessions side by side', () => {
  const NEWER: Reading = {
    at: NOW + MIN,
    limits: [
      { kind: 'five_hour', percentUsed: 40, resetsAt: '2026-10-16T20:00:00Z' },
      { kind: 'seven_day', percentUsed: 9, resetsAt: '2026-10-19T23:00:00Z' },
    ],
  }

  test('a measurement that moved is shared with the other sessions', async ($, on) => {
    const { store } = world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    await $.session.measure({ context: { window: 200_000 }, rateLimits: NEWER.limits, changed: ['rateLimits'] })

    expect(store.reading).toEqual({ at: NOW, limits: NEWER.limits })
  })

  test('an idle session takes up the newer reading another one shared', async ($, on) => {
    const { clock, store } = world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    store.reading = NEWER
    await clock.advance(TICK)

    const lines = (await ui.findAll({ type: 'Text', text: LIMIT_TEXT })).map(t => t.text)
    expect(lines).toEqual(['Сессия: 40%, сброс через 2 ч 53 мин', 'Неделя: 9%, сброс через 3 д 5 ч'])
  })

  test('a fresh session starts from the shared reading', async ($, on) => {
    world(on, [], { reading: NEWER, limits: LIMITS })
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /^Сессия/ }))?.text).toBe('Сессия: 40%, сброс через 2 ч 54 мин')
  })

  test('a reading that did not move overwrites nothing', async ($, on) => {
    const { clock, store } = world(on, LIMITS, { reading: NEWER })
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    await clock.advance(TICK)
    await $.session.measure({ context: FILLED, rateLimits: LIMITS, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(store.reading).toEqual(NEWER)
    expect((await ui.find({ type: 'Text', text: /^Сессия/ }))?.text).toBe('Сессия: 40%, сброс через 2 ч 53 мин')
  })
})

describe('two accounts on one computer', () => {
  const WORK: Reading = {
    at: NOW + MIN,
    limits: [
      { kind: 'five_hour', percentUsed: 97, resetsAt: '2026-10-16T18:30:00Z' },
      { kind: 'seven_day', percentUsed: 100, resetsAt: '2026-10-21T09:00:00Z' },
    ],
  }
  const linesOf = async ($: Engine) => {
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    return (await ui.findAll({ type: 'Text', text: LIMIT_TEXT })).map(t => t.text)
  }

  test('one account’s reading is no news to a session of the other', async ($, on) => {
    const { clock, store } = world(on, LIMITS)
    await $.session.start(START)
    store.reading = WORK
    await clock.advance(TICK)
    expect(await linesOf($)).toEqual(['Сессия: 8%, сброс через 2 ч 53 мин', 'Неделя: 5%, сброс через 3 д 5 ч'])

    // A newer one of its own account waits behind the other's.
    store.reading = { ...WORK, others: [{ at: NOW + MIN, limits: LIMITS.map(limit => ({ ...limit, percentUsed: 30 })) }] }
    await clock.advance(TICK)
    expect(await linesOf($)).toEqual(['Сессия: 30%, сброс через 2 ч 53 мин', 'Неделя: 30%, сброс через 3 д 5 ч'])
  })

  test('each keeps its own reading in the store', async ($, on) => {
    const { store } = world(on, LIMITS, { reading: { ...WORK, at: NOW - MIN } })
    await $.session.start(START)
    await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] })
    expect(store.reading).toEqual({ at: NOW, limits: LIMITS, others: [{ at: NOW - MIN, limits: WORK.limits }] })
  })

  test('a session that began with the other account’s reading drops it once it knows its own', async ($, on) => {
    const { clock, usage } = world(on, [], { reading: { ...WORK, at: NOW } })
    await $.session.start(START)
    expect(await linesOf($)).toEqual(['Сессия: 97%, сброс через 1 ч 24 мин', 'Неделя: 100%, сброс через 4 д 15 ч'])
    usage.rateLimits = LIMITS
    await clock.advance(TICK)
    expect(await linesOf($)).toEqual(['Сессия: 8%, сброс через 2 ч 53 мин', 'Неделя: 5%, сброс через 3 д 5 ч'])
  })

  test('Claude is not told of a limit that may be the other account’s', async ($, on) => {
    const { usage, told } = world(on, [], { reading: { ...WORK, at: NOW } })
    composer(on)
    await $.session.start(START)
    await say($, 'Привет')
    expect(told()).toEqual([])

    usage.rateLimits = WORK.limits as SessionRateLimit[]
    await say($, 'Ещё')
    expect(told()).toEqual([expect.stringMatching(/на исходе/)])
  })

  test('the next window of the same account is no other account', async ($, on) => {
    const { clock, store } = world(on, LIMITS)
    await $.session.start(START)
    store.reading = { at: NOW + MIN, limits: [{ kind: 'five_hour', percentUsed: 1, resetsAt: '2026-10-17T00:50:00Z' }, LIMITS[0]] }
    await clock.advance(TICK)
    expect((await linesOf($))[0]).toBe('Сессия: 1%, сброс через 7 ч 43 мин')
  })
})

describe('context', () => {
  test('shows the fill on the right on every surface', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, surface })
      expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: 12% (120k из 1M)')
      expect(await ui.find({ key: 'compact' })).toBeDefined()
    }
  })

  test('every line is bold and dim, the row centred', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, surface })
      expect((await ui.findAll({ type: 'Box' }))[0]?.props.justifyContent).toBe('center')
      await ui.press({ key: 'compact' })

      const texts = await ui.findAll({ type: 'Text' })
      expect(texts.map(t => t.text)).toEqual([
        'Сессия: 8%, сброс через 2 ч 54 мин',
        'Неделя: 5%, сброс через 3 д 5 ч',
        'Контекст: 12% (120k из 1M)',
        'Сжать разговор?',
      ])
      expect(texts.map(t => t.props.weight)).toEqual(Array(4).fill('bold'))
      expect(texts.map(t => t.props.color ?? (t.props.dimColor ? 'dim' : undefined))).toEqual([
        'suggestion',
        'merged',
        'text',
        'dim',
      ])
      await ui.press({ key: 'compact-no' })
      await ui.unmount()
    }
  })

  test('says it waits for a reply before the first one', async ($, on) => {
    world(on, [])
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: обновится после ответа')
  })

  test('follows each measurement', async ($, on) => {
    world(on, LIMITS)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    await $.session.measure({ context: FILLED, rateLimits: [], changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: 12% (120k из 1M)')
  })

  test('hides the button while a turn runs', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, isWorking: true }, surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: 12% (120k из 1M)')
    expect(await ui.find({ key: 'compact' })).toBeUndefined()
  })

  test('picks up a /clear with no measurement of its own', async ($, on) => {
    const { clock, usage } = world(on, LIMITS, {}, FILLED)
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    usage.context = { window: 1_000_000 }
    await clock.advance(TICK)

    expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: обновится после ответа')
  })
})

// The engine's /compact: it compacts through the session.compact hooks.
function compactCommand(on: On, compact: () => Promise<unknown>) {
  const runs: string[] = []
  on('command.run', { command: 'compact' }, async ($, e) => {
    runs.push(e.args)
    await compact()
    return { text: 'Compacted' }
  })
  return runs
}

describe('compact button', () => {
  test('asks first, then runs /compact and shows the new size', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    const runs = compactCommand(on, () => $.session.compact({ trigger: 'manual', messages: SUMMARY }))
    on('session.compact', () => ({ messages: SUMMARY, tokensBefore: 120_000, tokensAfter: 30_000 }))
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, surface })
      await ui.press({ key: 'compact' })
      expect((await ui.find({ type: 'Text', text: /^Сжать .*\?/ }))?.text).toBe('Сжать разговор?')
      expect(await ui.find({ key: 'compact' })).toBeUndefined()

      await ui.press({ key: 'compact-yes' })
      expect(await ui.find({ type: 'Text', text: /^Сжать\?/ })).toBeUndefined()
      expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: ≈3% (30k из 1M) после сжатия')
      await ui.unmount()
    }

    expect(runs).toEqual([''])
  })

  test('a /compact typed by hand shows the new size too', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    on('session.compact', () => ({ messages: SUMMARY, tokensAfter: 50_000 }))
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })

    await $.session.compact({ trigger: 'manual', messages: SUMMARY })
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: ≈5% (50k из 1M) после сжатия')

    await $.session.measure({ context: FILLED, rateLimits: [], changed: ['context'] })
    expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: 12% (120k из 1M)')
  })

  test('"Нет" leaves the conversation as it is', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    const runs = compactCommand(on, () => $.session.compact({ trigger: 'manual', messages: SUMMARY }))
    on('session.compact', () => ({ messages: SUMMARY }))
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'compact' })
    await ui.press({ key: 'compact-no' })

    expect(runs).toEqual([])
    expect(await ui.find({ key: 'compact' })).toBeDefined()
  })

  test('a refusal brings the button back and leaves the fill', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    compactCommand(on, () => $.session.compact({ trigger: 'manual', messages: SUMMARY }))
    on('session.compact', () => ({ skip: 'blocked by a hook' }))
    await $.session.start({ cwd: 'C:/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await ui.press({ key: 'compact' })
    await ui.press({ key: 'compact-yes' })

    expect(await ui.find({ key: 'compact' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /^Контекст/ }))?.text).toBe('Контекст: 12% (120k из 1M)')
  })
})

describe('gauges on the desktop', () => {
  const TILES = ['compact', 'later', 'spent-toggle', 'sleep', 'settings']

  test('each limit and the context is a label over a bar', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    await $.session.measure({ context: FILLED, rateLimits: LIMITS, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    const words = wordsOf(await ui.find({ key: 'meters' }))
    expect(words.seen).toEqual(['Сессия', '8%', '2 ч 54 мин', 'Неделя', '5%', '3 д 5 ч', 'Контекст', '12%', '120k из 1M'])
    // Under the pointer, the time of the reset by the clock.
    expect(words.card).toEqual(LIMITS.map(({ resetsAt = '' }) => `Сброс ${formatAt(Date.parse(resetsAt), NOW)}`).reverse())
    expect(await ui.findAll({ type: 'Svg' })).toHaveLength(3 + 5)
    expect(await ui.find({ key: 'compact' })).toBeDefined()
    expect(await ui.find({ key: 'later' })).toBeDefined()
  })

  test('the context has a colour only as it runs out, the banknote only its own', async ($, on) => {
    const { usage } = world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const bar = async () => String((await ui.findAll({ type: 'Svg' })).find(({ props }) => String(props.alt).startsWith('Контекст'))?.props.source)
    expect(await bar()).not.toMatch(/fill="#(?!888888)/)
    expect(JSON.stringify(await ui.find({ key: 'spent-toggle-tile' }))).not.toMatch(/#46A758/)

    usage.context = { tokens: 780_000, window: 1_000_000, percent: 78 }
    await $.session.measure({ context: usage.context, rateLimits: [], changed: ['context'] })
    expect(await bar()).toMatch(/fill="#E0A030"/)
  })

  // The app draws no pictures inside buttons there, and a button left empty by
  // that shows its name.
  test('before the first message: pictures outside the buttons, and only what works yet', async ($, on) => {
    world(on, LIMITS)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, requestId: 'above-prompt-draft', surface: 'desktop' })
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map(button => button.key)).toEqual(['later', 'spent-toggle', 'sleep', 'settings'])
    for (const button of buttons) {
      expect(JSON.stringify(button.children)).not.toMatch(/"Svg"/)
      expect(button.text?.trim()).not.toBe('')
    }
    expect(await ui.findAll({ type: 'Svg' })).toHaveLength(2 + 4)
    expect(await ui.find({ type: 'Text', text: 'Контекст' })).toBeUndefined()
  })

  test('the time picker is a row of its own, the buttons keep their places', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    await ui.press({ key: 'later' })
    expect(await ui.find({ key: 'later-custom' })).toBeUndefined()
    expect((await ui.find({ key: 'later-reset' }))?.text).toBe('после сброса')
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual([
      ...TILES,
      'later-cancel',
      'later-reset',
      'later-30',
      'later-60',
      'later-120',
      'later-other',
    ])
    // The buttons of a row are of one width, whatever they say.
    const cells = await Promise.all([30, 60, 120, 'other'].map(what => ui.find({ key: `later-${what}-cell` })))
    expect(cells.map(cell => cell?.props.width)).toEqual(['23%', '23%', '23%', '23%'])
    expect((await ui.find({ key: 'later-reset-cell' }))?.props.width).toBe('100%')

    // The button that asked closes it too, and another one takes its place.
    await ui.press({ key: 'later' })
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual(TILES)
    await ui.press({ key: 'later' })
    await ui.press({ key: 'compact' })
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual([...TILES, 'compact-yes', 'compact-no'])
    await ui.press({ key: 'settings' })
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual([...TILES, 'set-done', 'set-continue', 'set-cap-none', 'set-cap-80', 'set-cap-90', 'set-cap-95'])
    await ui.press({ key: 'later' })
    await ui.press({ key: 'later-cancel' })
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual(TILES)
  })

  test('while Claude works the compact button stays, faint, and does nothing', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, isWorking: true }, surface: 'desktop' })
    await ui.press({ key: 'compact' })
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual(TILES)
    expect(await ui.find({ type: 'Text', text: 'Сжать, когда закончит' })).toBeDefined()
  })

  test('the gauges stay abreast in a narrow chat, the buttons in one row under them', async ($, on) => {
    world(on, LIMITS, {}, FILLED)
    composer(on)
    await $.session.start(START)
    const look = async (bodyColumns: number) => {
      const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns }, surface: 'desktop' })
      const [top, meter, tiles] = await Promise.all(['top', 'meter-five_hour', 'tiles'].map(key => ui.find({ key })))
      return [top?.props.flexDirection, meter?.props.width, tiles?.props.flexWrap]
    }
    expect(await look(30)).toEqual(['column', '31%', undefined])
    expect(await look(50)).toEqual(['column', '31%', undefined])
    expect(await look(82)).toEqual(['row', '31%', undefined])
  })
})

describe('the lock', () => {
  const inMode = (on: On, value: string) => on('state.get', { plugin: 'engine', key: 'mode' }, () => ({ value: { value, version: 1 } }))

  test('shows what Claude may do and puts the app’s own command into an empty box', async ($, on) => {
    const { toasts } = world(on, LIMITS)
    inMode(on, 'bypassPermissions')
    const { box, sent } = composer(on)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: 'Доступ: полный' })).toBeDefined()
    await ui.press({ key: 'access' })
    expect(box.text).toBe('/permissions')
    expect(sent).toEqual([]) // the person sends it and picks
    expect(toasts.at(-1)).toMatch(/^Нажми Enter/)
  })

  test('leaves a draft alone', async ($, on) => {
    const { toasts } = world(on, LIMITS)
    inMode(on, 'default')
    const { box } = composer(on, 'Проверь сборку')
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'access' })
    expect(box.text).toBe('Проверь сборку')
    expect(toasts.at(-1)).toMatch(/Ctrl\+Shift\+M/)
  })

  test('is not there where the mode is not known', async ($, on) => {
    world(on, LIMITS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await ui.find({ key: 'access' })).toBeUndefined()
  })
})
