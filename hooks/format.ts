import type { Context, Limit } from '../types'

const ORDER = ['five_hour', 'seven_day']

export function labelOf(kind: string): string {
  if (kind === 'five_hour') return 'Сессия'
  if (kind === 'seven_day') return 'Неделя'
  if (kind.startsWith('seven_day_')) return `Неделя · ${kind.slice('seven_day_'.length)}`
  if (kind === 'spend_limit') return 'Расход'
  return kind
}

export function formatLeft(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'меньше минуты'

  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = minutes % 60

  if (d > 0) return h > 0 ? `${d} д ${h} ч` : `${d} д`
  if (h > 0) return m > 0 ? `${h} ч ${m} мин` : `${h} ч`
  return `${m} мин`
}

// "через 2 ч", "меньше чем через минуту".
export const formatIn = (ms: number) => (ms < 60_000 ? 'меньше чем через минуту' : `через ${formatLeft(ms)}`)

const DAYS = ['в воскресенье', 'в понедельник', 'во вторник', 'в среду', 'в четверг', 'в пятницу', 'в субботу']
const two = (n: number) => String(n).padStart(2, '0')
const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()

// The clock's own time, by the computer's zone: "в 14:30", "завтра в 2:10",
// "в среду в 5:45", and by its date once the day's name would be today's again.
export function formatAt(ms: number, now: number): string {
  const at = new Date(Math.round(ms / 60_000) * 60_000)
  const time = `в ${at.getHours()}:${two(at.getMinutes())}`
  const days = Math.round((midnight(at) - midnight(new Date(now))) / 86_400_000)
  if (days === 0) return time
  if (days === 1) return `завтра ${time}`
  return `${days > 1 && days < 7 ? DAYS[at.getDay()] : `${at.getDate()}.${two(at.getMonth() + 1)}`} ${time}`
}

function rank(kind: string): number {
  const i = ORDER.indexOf(kind)
  return i === -1 ? ORDER.length : i
}

export type Row = { text: string; color: string }

// Theme keys, so the colours follow the person's light or dark theme.
function colorOf(kind: string): string {
  if (kind === 'five_hour') return 'suggestion'
  if (kind.startsWith('seven_day')) return 'merged'
  return 'text' // the context's too: a colour there means that it runs out
}

// Near the edge the group's own colour gives way to a warning.
export function toneOf(kind: string, percent: number): string {
  if (percent >= 90) return 'error'
  if (percent >= 75) return 'warning'
  return colorOf(kind)
}

export function describeLimits(limits: readonly Limit[], now: number): Row[] {
  return [...limits]
    .sort((a, b) => rank(a.kind) - rank(b.kind))
    .map(limit => {
      const label = labelOf(limit.kind)
      const percent = Math.round(limit.percentUsed)
      const color = toneOf(limit.kind, percent)
      const resetsAt = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)

      if (Number.isNaN(resetsAt)) return { text: `${label}: ${percent}%`, color }
      if (resetsAt <= now) return { text: `${label}: лимит обновился`, color: 'success' }

      return { text: `${label}: ${percent}%, сброс ${formatIn(resetsAt - now)}`, color }
    })
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n)
  const k = Math.round(n / 1000)
  if (k < 1000) return `${k}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

// A great many tokens, in words: "850 тыс.", "48 млн", "1,2 млрд".
export function formatMany(n: number): string {
  const [size, word] = n < 999_500 ? [1000, 'тыс.'] : n < 999_500_000 ? [1_000_000, 'млн'] : [1_000_000_000, 'млрд']
  return `${formatShort(n / size)} ${word}`
}

// "1,9", "48".
export const formatShort = (n: number) => (n < 10 ? n.toFixed(1).replace(/\.0$/, '').replace('.', ',') : String(Math.round(n)))

// The fill comes with each reply; right after a compaction there is none
// yet, so the size the compaction reported stands in until the next one.
export function describeContext(context: Context | null, compactedTo: number | null): Row | null {
  if (context === null || !(context.window > 0)) return null

  const window = formatTokens(context.window)
  const percentOf = (tokens: number) => Math.round((tokens / context.window) * 100)

  if (context.tokens !== undefined) {
    const percent = context.percent ?? percentOf(context.tokens)
    return {
      text: `Контекст: ${percent}% (${formatTokens(context.tokens)} из ${window})`,
      color: toneOf('context', percent),
    }
  }
  if (compactedTo !== null) {
    const percent = percentOf(compactedTo)
    return {
      text: `Контекст: ≈${percent}% (${formatTokens(compactedTo)} из ${window}) после сжатия`,
      color: toneOf('context', percent),
    }
  }
  return { text: 'Контекст: обновится после ответа', color: colorOf('context') }
}

const MIN_MS = 60_000
export const MAX_DELAY_MS = 7 * 24 * 60 * MIN_MS

// A wait as a person writes it: "90" (minutes), "2ч", "1ч30м", "1.5h",
// "45 мин", "1:30". Null for anything else, under a minute or over a week.
export function parseDelay(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/,/g, '.')
  if (s === '') return null

  let minutes: number | null = null
  const clock = /^(\d{1,3}):(\d{1,2})$/.exec(s)
  const parts =
    /^(?:(\d+(?:\.\d+)?)\s*(?:ч|час[а-я]*|h|hours?|hrs?))?\s*(?:(\d+(?:\.\d+)?)\s*(?:м|мин[а-я]*|m|min[a-z]*)?)?$/.exec(s)

  if (clock) minutes = Number(clock[1]) * 60 + Number(clock[2])
  else if (parts && (parts[1] !== undefined || parts[2] !== undefined)) {
    minutes = Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0)
  }
  if (minutes === null || !Number.isFinite(minutes)) return null

  const ms = Math.round(minutes * MIN_MS)
  return ms >= MIN_MS && ms <= MAX_DELAY_MS ? ms : null
}

// The wait a line begins with and what follows it, as it was written.
const LEADING =
  /^(?:\d+(?:[.,]\d+)?\s*(?:час[а-я]*|ч|hours?|hrs?|h)(?![а-яёa-z])(?:\s*\d+\s*(?:мин[а-я]*|м|min[a-z]*|m)(?![а-яёa-z]))?|\d+(?:[.,]\d+)?\s*(?:час[а-я]*|ч|h)\d+(?:мин[а-я]*|м|min[a-z]*|m)?|\d+(?:[.,]\d+)?\s*(?:мин[а-я]*|м|min[a-z]*|m)|\d{1,3}:\d{2}|\d+(?:[.,]\d+)?)(?=\s|$)/i

export function splitDelay(line: string): { ms: number; text: string } | null {
  const [wait] = LEADING.exec(line) ?? []
  const ms = wait === undefined ? null : parseDelay(wait)
  return wait === undefined || ms === null ? null : { ms, text: line.slice(wait.length).trim() }
}

// "1 вопрос", "2 вопроса", "5 вопросов".
export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100
  const units = n % 10
  if (units === 1 && tens !== 11) return `${n} ${one}`
  if (units >= 2 && units <= 4 && (tens < 12 || tens > 14)) return `${n} ${few}`
  return `${n} ${many}`
}

// A message as the lists name it: its start, and whether a picture goes with it.
export function titleOf(message: { text: string; pictures?: readonly string[] }, max?: number): string {
  return `«${[preview(message.text, max), picturesOf(message)].filter(part => part !== '').join(' + ')}»`
}

export const picturesOf = ({ pictures = [] }: { pictures?: readonly string[] }) =>
  pictures.length === 0 ? '' : pictures.length === 1 ? 'скриншот' : plural(pictures.length, 'скриншот', 'скриншота', 'скриншотов')

export const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

// The start of a held message, on one line, to tell it by.
export function preview(text: string, max = 28): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`
}

// One gauge of the band where a surface draws bars: its name, the coloured
// figure beside it, a quiet detail under the bar, how full the bar is, and what
// shows under the pointer.
export type Meter = { key: string; name: string; value: string; detail: string; color: string; percent: number; hint?: string }

export function limitMeters(limits: readonly Limit[], now: number): Meter[] {
  return [...limits]
    .sort((a, b) => rank(a.kind) - rank(b.kind))
    .map(limit => {
      const name = labelOf(limit.kind)
      const percent = Math.round(limit.percentUsed)
      const resetsAt = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)

      if (!Number.isNaN(resetsAt) && resetsAt <= now) {
        return { key: limit.kind, name, value: '0%', detail: 'обновился', color: 'success', percent: 0 }
      }
      return {
        key: limit.kind,
        name,
        value: `${percent}%`,
        detail: Number.isNaN(resetsAt) ? '' : formatLeft(resetsAt - now),
        color: toneOf(limit.kind, percent),
        percent,
        ...(Number.isNaN(resetsAt) ? {} : { hint: `Сброс ${formatAt(resetsAt, now)}` }),
      }
    })
}

export function contextMeter(context: Context | null, compactedTo: number | null): Meter | null {
  if (context === null || !(context.window > 0)) return null

  const window = formatTokens(context.window)
  const percentOf = (tokens: number) => Math.round((tokens / context.window) * 100)

  if (context.tokens !== undefined) {
    const percent = context.percent ?? percentOf(context.tokens)
    return {
      key: 'context',
      name: 'Контекст',
      value: `${percent}%`,
      detail: `${formatTokens(context.tokens)} из ${window}`,
      color: toneOf('context', percent),
      percent,
    }
  }
  if (compactedTo !== null) {
    const percent = percentOf(compactedTo)
    return {
      key: 'context',
      name: 'Контекст',
      value: `≈${percent}%`,
      detail: `${formatTokens(compactedTo)} из ${window}`,
      color: toneOf('context', percent),
      percent,
    }
  }
  return { key: 'context', name: 'Контекст', value: '', detail: 'после ответа', color: colorOf('context'), percent: 0 }
}
