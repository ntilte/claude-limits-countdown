import type { Limit, Spent } from '../types'
import { capitalized, formatMany, formatShort, plural } from './format'
import { columnsOf } from './icons'
import { isUsual, ratioOf, sizeOf, sizesBefore, tokensOf, usualOf, windowOf, windowsToCompare } from './spend'

// What «Расход» shows of a limit: the figure and how it compares are in sight,
// how they came about shows under the pointer.

export const LIMIT_NAME: Record<string, string | undefined> = { five_hour: 'сессия', seven_day: 'неделя' }

const dollars = (usd: number) => `${usd < 10 ? usd.toFixed(1).replace('.', ',') : String(Math.round(usd))} $`
const unbroken = (text: string) => text.replace(/ /g, '\u00a0')

type Card = {
  key: string
  // The second of each pair is for a chat too narrow for the first.
  titles: readonly [string, string]
  gone: string
  notes: readonly [string, string]
  // How the limit compares with the ones before it; null while that is not known.
  change: string | null
  sizes: number[]
  // What part of all the tokens these are.
  share?: number
  details: string[]
}

const SPAN: Record<string, string> = { five_hour: 'сессию', seven_day: 'неделю' }
const about = (tokens: number) => `≈\u00a0${unbroken(formatMany(tokens))}`

const waitText = (kind: string, more: number) =>
  kind === 'seven_day' ? 'Сравню с прошлой, когда эта закончится' : `Сравню с прошлыми через ${plural(more, 'окно', 'окна', 'окон')}`

const same = (text: string) => [text, text] as const

export function spentCards(account: readonly Spent[], limits: readonly Limit[]): Card[] {
  return ['five_hour', 'seven_day'].flatMap(kind => {
    const window = windowOf(account, limits, kind)
    const tokens = window === undefined ? null : tokensOf(window)
    if (window === undefined || tokens === null) return []
    const size = sizeOf(window)
    const usual = usualOf(account, window)
    const ratio = ratioOf(account, window)
    return [
      {
        key: kind,
        titles: [`Токены за ${SPAN[kind]}`, `За ${SPAN[kind]}`],
        gone: about(tokens.gone),
        notes: same(`осталось ${unbroken(formatMany(tokens.left))}`),
        change: ratio === null || isUsual(ratio) ? null : `лимит ×${formatShort(ratio)}`,
        sizes: size === null || usual === null ? [] : [...sizesBefore(account, window).reverse(), size],
        details: [
          size === null ? 'Размер лимита пока не ясен' : `Весь лимит ≈ ${dollars(size)} по ценам API`,
          usual === null ? waitText(kind, windowsToCompare(account, window)) : `Обычно ≈ ${dollars(usual)}`,
        ],
      },
    ]
  })
}

// Which of the tokens were new to Claude and which it read over again: of the
// week, with the session under it, or of the one that is known.
export function kindCards(account: readonly Spent[], limits: readonly Limit[]): Card[] {
  const known = ['seven_day', 'five_hour'].flatMap(kind => {
    const window = windowOf(account, limits, kind)
    const tokens = window === undefined ? null : tokensOf(window)
    return tokens === null ? [] : [{ kind, ...tokens }]
  })
  const [main, session] = known
  if (main === undefined) return []
  const share = Math.round(main.fresh * 100)
  const card = (key: string, name: string, part: number, of: (fresh: number) => number, details: string[]): Card => {
    const inSession = session === undefined ? '' : unbroken(formatMany(session.gone * of(session.fresh)))
    return {
      key,
      titles: [`${name} за ${SPAN[main.kind]}`, name],
      gone: about(main.gone * of(main.fresh)),
      notes: session === undefined ? same('') : [`за сессию ${inSession}`, `сессия ${inSession}`],
      change: null,
      sizes: [],
      share: part,
      details,
    }
  }
  return [
    card('fresh', 'Чистые', share, fresh => fresh, ['Новое для Claude', 'Что прочитал и написал']),
    card('reread', 'Повторные', 100 - share, fresh => 1 - fresh, ['Claude перечитывает чат', 'Раз в 10 дешевле чистых']),
  ]
}

// The terminal has no pointer to hover with: a line for each limit, and one for
// the kinds of tokens.
export const spentLine = ({ titles, gone, notes, change, details }: Card) =>
  [`${titles[0]}: ${gone}`, notes[0], change ?? (details[1] ?? '').toLowerCase()].join(', ')

export const kindLine = (cards: readonly Card[]) =>
  capitalized(cards.map(({ titles, gone, share }) => `${titles[0].toLowerCase()}: ${gone} (${share}%)`).join(', '))

export const NOTHING_YET = 'Начал считать. Цифры появятся, когда Claude немного поработает.'

// The columns stand for the sizes a limit came out at, the present one last.
export const chartOf = ({ sizes, change }: Card, most: number) => ({
  ...columnsOf(sizes.slice(-most), change === null ? 'success' : 'warning'),
  alt: `Весь лимит по порядку: ${sizes.slice(-most).map(dollars).join(', ')}`,
})
