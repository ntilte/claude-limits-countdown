import type { Night } from '../types'
import { plural } from './format'

// What went on without the person: how it ended is in sight, the figures behind
// it show under the pointer.

const refused = ({ refusals }: Night) => (refusals > 0 ? [plural(refusals, 'отказ', 'отказа', 'отказов')] : [])

export const questionsCount = ({ questions }: Night) => plural(questions.length, 'вопрос', 'вопроса', 'вопросов')

// A refusal is in sight too: what Claude was not allowed may be left undone.
export function nightTitle(log: Night): string {
  if (log.stop !== undefined) return log.stop
  const no = refused(log)
  if (log.isDone) return no.length > 0 ? `Ночь: готово, ${no[0]}` : 'Ночь: всё готово'
  if (log.resumes > 0) return ['Продолжил без тебя', ...no].join(', ')
  const parts = [...(log.sent > 0 ? [plural(log.sent, 'задание', 'задания', 'заданий')] : []), ...no]
  return parts.length > 0 ? `Без тебя: ${parts.join(', ')}` : 'Без тебя'
}

export const nightDetails = ({ resumes, nudges, sent, refusals }: Night): string[] =>
  (
    [
      ['Продолжений', resumes],
      ['Остановок на полпути', nudges],
      ['Отправлено заданий', sent],
      ['Отказов в разрешении', refusals],
    ] as const
  ).flatMap(([name, count]) => (count > 0 ? [`${name}: ${count}`] : []))

// All of it in a row, for the terminal, which has no pointer to hover with.
export const nightParts = (log: Night): string[] => [
  ...(log.resumes > 0 ? [plural(log.resumes, 'продолжение', 'продолжения', 'продолжений')] : []),
  ...(log.nudges > 0 ? [plural(log.nudges, 'подталкивание', 'подталкивания', 'подталкиваний')] : []),
  ...(log.sent > 0 ? [plural(log.sent, 'задание', 'задания', 'заданий')] : []),
  ...refused(log),
  ...(log.questions.length > 0 ? [questionsCount(log)] : []),
  ...(log.isDone ? ['готово'] : []),
]
