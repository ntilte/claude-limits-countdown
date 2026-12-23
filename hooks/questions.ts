// «Вопросы на потом»: the list Claude writes at the end of a reply while the
// person is away, read back so that the band can show it in the morning.

const HEADING = /^[\s#*_>]*вопросы на потом/i
const ITEM = /^(\s*)(?:\d{1,2}[.)]|[-*•])\s+(\S.*)$/

const plainText = (markdown: string) =>
  markdown
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()

// The questions under the reply's last such heading. A line that carries an
// item on, a nested bullet too, belongs to it; a paragraph after the list is no
// longer part of it.
export function questionsOf(reply: string): string[] {
  const lines = reply.split(/\r?\n/)
  const start = lines.reduce((last, line, i) => (HEADING.test(line) ? i : last), -1)
  if (start === -1) return []

  const listed: string[] = []
  const loose: string[] = []
  let margin: number | null = null
  let isAfterGap = false
  for (const line of lines.slice(start + 1)) {
    const [, indent = '', item] = ITEM.exec(line) ?? []
    if (line.trim() === '') isAfterGap = true
    else if (item !== undefined && indent.length <= (margin ??= indent.length)) {
      listed.push(item)
      isAfterGap = false
    } else if (listed.length === 0) loose.push(line)
    else if (item === undefined && (isAfterGap || line.startsWith('#'))) break
    else listed.push(`${listed.pop()} ${(item ?? line).trim()}`)
  }
  // One question is often written with no number in front.
  const found = listed.length > 0 ? listed : loose.filter(line => line.includes('?'))
  return found.map(plainText).filter(question => question !== '')
}

const FILLER = new Set(['чтобы', 'сейчас', 'можно', 'нужно', 'если', 'когда', 'этот', 'этого', 'этом', 'какой', 'какая', 'только', 'сначала'])

// What a question is about, endings and small words aside.
const stemsOf = (question: string) =>
  new Set(
    (question.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]{4,}/gu) ?? [])
      .filter(word => !FILLER.has(word))
      .map(word => word.slice(0, 5)),
  )

// The same question in other words: most of the shorter one's words are in
// the longer one. Measured on 58 questions from real nights: two different
// ones of a list share 0.42 at most, a retold one 0.67 at least.
export function isSameQuestion(one: string, other: string): boolean {
  if (one === other) return true
  const [a, b] = [stemsOf(one), stemsOf(other)]
  const [few, many] = a.size <= b.size ? [a, b] : [b, a]
  return few.size > 1 && [...few].filter(stem => many.has(stem)).length / few.size >= 0.6
}

// Claude's newest list leads, in its own numbering, so that an answer by
// number means the same thing in both; what it no longer repeats comes after.
export const mergeQuestions = (newest: readonly string[], kept: readonly string[]): string[] => [
  ...newest,
  ...kept.filter(old => !newest.some(fresh => isSameQuestion(fresh, old))),
]
