// The band's pictures. A surface draws them as images: the theme's keys mean
// nothing there, `currentColor` is the text's own.
export const HEX: Record<string, string> = {
  suggestion: '#5B9DF0',
  merged: '#A78BFA',
  warning: '#E0A030',
  error: '#E5484D',
  success: '#46A758',
  moon: '#D9A92E',
}

const teeth = Array.from({ length: 8 }, (_, i) => {
  const at = (r: number, turn: number) => {
    const a = ((i + turn) / 8) * 2 * Math.PI
    return `${(8 + r * Math.sin(a)).toFixed(2)} ${(8 - r * Math.cos(a)).toFixed(2)}`
  }
  return [at(4.8, -0.33), at(6.6, -0.22), at(6.6, 0.22), at(4.8, 0.33)].join('L')
}).join('L')

// Drawn on a 16 by 16 field, strokes alone; the banknote is wider than it.
const ICONS = {
  compress: '<path d="M8 1.2v4.3M5.9 3.6 8 5.7l2.1-2.1M2.8 8h10.4M8 14.8v-4.3M5.9 12.4 8 10.3l2.1 2.1"/>',
  later: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.5V8l2.4 1.6"/>',
  money:
    '<rect x="-2.4" y="2" width="20.8" height="12" rx="2.2"/>' +
    '<path d="M9.9 6.3C9.6 5.7 8.9 5.4 8 5.4c-1.1 0-1.9.5-1.9 1.3C6.1 8.5 10 7.5 10 9.3c0 .8-.9 1.3-2 1.3-1 0-1.8-.4-2.1-1M8 4.3v1M8 10.7v1M.9 8h.01M15.1 8h.01"/>',
  lock: '<rect x="3" y="7" width="10" height="7" rx="1.8"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/>',
  unlock: '<rect x="3" y="7" width="10" height="7" rx="1.8"/><path d="M5.2 7V4.6a2.8 2.8 0 0 1 5.4-1"/>',
  moon: '<path d="M13.6 9.8A6 6 0 0 1 6.2 2.4a6 6 0 1 0 7.4 7.4Z"/>',
  gear: `<path d="M${teeth}Z"/><circle cx="8" cy="8" r="2"/>`,
  send: '<path d="M8 13V3.4M4 7.2l4-4 4 4"/>',
  cancel: '<path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6"/>',
}

export type Icon = keyof typeof ICONS
export type Tile = { icon: Icon; width: number; height: number; color?: string; isOn?: boolean; isOff?: boolean }

// A button as a picture: the icon on a rounded ground, tinted while it is on.
export function tileOf({ icon, width, height, color, isOn = false, isOff = false }: Tile): string {
  const ink = color === undefined ? 'currentColor' : (HEX[color] ?? 'currentColor')
  const strength = isOff ? 0.3 : ink === 'currentColor' && !isOn ? 0.75 : 1
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" rx="8" fill="${isOn ? ink : 'currentColor'}" fill-opacity="${isOn ? 0.24 : isOff ? 0.05 : 0.1}"/>` +
    `<g transform="translate(${(width - 16) / 2} ${(height - 16) / 2})" fill="none" stroke="${ink}" stroke-opacity="${strength}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">` +
    `${ICONS[icon]}</g></svg>`
  )
}

const BAR_HEIGHT = 6

// How full a limit is, drawn as wide as its place on the band.
export function barOf(percent: number, color: string, width: number): string {
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * width)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${BAR_HEIGHT}" viewBox="0 0 ${width} ${BAR_HEIGHT}" preserveAspectRatio="none">` +
    `<rect width="${width}" height="${BAR_HEIGHT}" rx="3" fill="#888888" fill-opacity="0.28"/>` +
    (filled > 0 ? `<rect width="${Math.max(BAR_HEIGHT, filled)}" height="${BAR_HEIGHT}" rx="3" ${HEX[color] === undefined ? 'fill="currentColor" fill-opacity="0.6"' : `fill="${HEX[color]}"`}/>` : '') +
    '</svg>'
  )
}

const COLUMN = { width: 6, gap: 2, height: 22 } as const

// Amounts side by side, the latest last and in colour.
export function columnsOf(amounts: readonly number[], color: string): { source: string; width: number; height: number } {
  const { width: wide, gap, height } = COLUMN
  const width = amounts.length * (wide + gap) - gap
  const tallest = Math.max(...amounts)
  const columns = amounts.map((amount, i) => {
    const tall = Math.max(3, Math.round((amount / tallest) * height))
    const look = i === amounts.length - 1 ? `fill="${HEX[color] ?? '#888888'}"` : 'fill="#888888" fill-opacity="0.45"'
    return `<rect x="${i * (wide + gap)}" y="${height - tall}" width="${wide}" height="${tall}" rx="1.5" ${look}/>`
  })
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${columns.join('')}</svg>`
  return { source, width, height }
}
