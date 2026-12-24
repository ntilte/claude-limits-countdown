// «Вопросы на потом»: the list Claude writes at the end of a reply while the
// person is away, read back so that the band can show it in the morning.

const HEADING = /^[^\p{L}]*вопросы на потом/iu
// Where the list is over: another heading, or the word that ends the night.
const END = /^\s*#|^[^\p{L}]*ГОТОВО/u
// «Вопросов нет» in the place of a list.
const NONE = /^(пока )?(вопросов )?нет[\s.!]*$/i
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
  // The last one with a list: the words may close the reply once more.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const found = HEADING.test(lines[i] ?? '') ? listOf(lines.slice(i + 1)) : []
    if (found.length > 0) return found
  }
  return []
}

function listOf(lines: readonly string[]): string[] {
  const listed: string[] = []
  const loose: string[] = []
  let margin: number | null = null
  let isAfterGap = false
  for (const line of lines) {
    const [, indent = '', item] = ITEM.exec(line) ?? []
    if (line.trim() === '') isAfterGap = true
    else if (item !== undefined && indent.length <= (margin ??= indent.length)) {
      listed.push(item)
      isAfterGap = false
    } else if (listed.length === 0) loose.push(line)
    else if (item === undefined && (END.test(line) || (isAfterGap && !/^\s/.test(line)))) break
    else listed.push(`${listed.pop()} ${(item ?? line).trim()}`)
  }
  // One question is often written with no number in front.
  const found = listed.length > 0 ? listed : loose.filter(line => line.includes('?'))
  return found.map(plainText).filter(question => question !== '' && !NONE.test(question))
}

// More than this no one reads in the morning.
const MAX_QUESTIONS = 30

const FILLER = new Set(['чтобы', 'сейчас', 'можно', 'нужно', 'если', 'когда', 'этот', 'этого', 'этом', 'какой', 'какая', 'только', 'сначала'])

// What a question is about, endings and small words aside.
const stemsOf = (question: string) =>
  new Set(
    (question.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]{4,}/gu) ?? [])
      .filter(word => !FILLER.has(word))
      .map(word => word.slice(0, 5)),
  )

// Names and numbers tell questions apart: «удалить staging?» and «удалить
// production?» are two of them, however alike the rest is.
const namesOf = (question: string): string[] => question.toLowerCase().match(/[a-z0-9](?:[\w.-]*\w)?/g) ?? []
const isAboutOther = (one: string, other: string) => namesOf(one).some(name => !namesOf(other).includes(name))

// The same question in other words: most of the shorter one's words are in
// the longer one. Measured on 58 questions from real nights: two different
// ones of a list share 0.42 at most, a retold one 0.67 at least.
export function isSameQuestion(one: string, other: string): boolean {
  if (one === other) return true
  if (isAboutOther(one, other) && isAboutOther(other, one)) return false
  const [a, b] = [stemsOf(one), stemsOf(other)]
  const [few, many] = a.size <= b.size ? [a, b] : [b, a]
  return few.size > 1 && [...few].filter(stem => many.has(stem)).length / few.size >= 0.6
}

// Claude's newest list leads, in its own numbering, so that an answer by
// number means the same thing in both; what it no longer repeats comes after.
export const mergeQuestions = (newest: readonly string[], kept: readonly string[]): string[] =>
  [...newest, ...kept.filter(old => !newest.some(fresh => isSameQuestion(fresh, old)))].slice(0, MAX_QUESTIONS)
