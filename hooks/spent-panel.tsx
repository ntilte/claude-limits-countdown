import type { Limit, Spent } from '../types'
import { formatMany, formatShort, plural } from './format'
import { columnsOf } from './icons'
import { isUsual, ratioOf, sizeOf, sizesBefore, tokensOf, usualOf, windowOf, windowsToCompare } from './spend'

// What «Расход» shows of a limit: the figure and how it compares are in sight,
// how they came about shows under the pointer.

export const LIMIT_NAME: Record<string, string | undefined> = { five_hour: 'сессия', seven_day: 'неделя' }

const dollars = (usd: number) => `${usd < 10 ? usd.toFixed(1).replace('.', ',') : String(Math.round(usd))} $`
const unbroken = (text: string) => text.replace(/ /g, '\u00a0')

type Card = {
  kind: string
  // «за сессию»
  span: string
  gone: string
  left: string
  // How the limit compares with the ones before it; null while that is not known.
  change: string | null
  sizes: number[]
  details: string[]
}

const waitText = (kind: string, more: number) =>
  kind === 'seven_day' ? 'Сравню с прошлой, когда эта закончится' : `Сравню с прошлыми через ${plural(more, 'окно', 'окна', 'окон')}`

export function spentCards(account: readonly Spent[], limits: readonly Limit[]): Card[] {
  return ['five_hour', 'seven_day'].flatMap(kind => {
    const window = windowOf(account, limits, kind)
    const tokens = window === undefined ? null : tokensOf(window)
    if (window === undefined || tokens === null) return []
    const size = sizeOf(window)
    const usual = usualOf(account, window)
    const ratio = ratioOf(account, window)
    const reread = Math.round((1 - tokens.fresh) * 100)
    return [
      {
        kind,
        span: kind === 'five_hour' ? 'сессию' : 'неделю',
        gone: `≈\u00a0${unbroken(formatMany(tokens.gone))}`,
        left: `осталось ${unbroken(formatMany(tokens.left))}`,
        change: ratio === null || isUsual(ratio) ? null : `лимит ×${formatShort(ratio)}`,
        sizes: size === null || usual === null ? [] : [...sizesBefore(account, window).reverse(), size],
        details: [
          size === null ? 'Размер лимита пока не ясен' : `Весь лимит ≈ ${dollars(size)} по ценам API`,
          usual === null ? waitText(kind, windowsToCompare(account, window)) : `Обычно ≈ ${dollars(usual)}`,
          ...(reread < 50 ? [] : [`${reread}% токенов — дешёвое повторное чтение`]),
        ],
      },
    ]
  })
}

// The terminal has no pointer to hover with: a line for each limit.
export const spentLine = ({ span, gone, left, change, details }: Card) =>
  [`Токены за ${span}: ${gone}`, left, change ?? (details[1] ?? '').toLowerCase()].join(', ')

export const NOTHING_YET = 'Начал считать. Цифры появятся, когда Claude немного поработает.'

// The columns stand for the sizes a limit came out at, the present one last.
export const chartOf = ({ sizes, change }: Card, most: number) => ({
  ...columnsOf(sizes.slice(-most), change === null ? 'success' : 'warning'),
  alt: `Весь лимит по порядку: ${sizes.slice(-most).map(dollars).join(', ')}`,
})
