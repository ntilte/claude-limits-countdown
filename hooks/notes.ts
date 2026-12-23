import type { EngineInterface } from 'claude-code'

import { formatIn, labelOf, preview } from './format'
import type { Near } from './limits'

// What the mod says to Claude. The person sees none of it.

// A reminder that goes with Claude's next request, in the middle of a turn
// too. The system prompt would not do: a conversation keeps the one it began
// with, so a switch flipped later never reached Claude there (0.10 did that).
export async function tell($: EngineInterface, text: string) {
  try {
    await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
  } catch {
    // an older Claude Code has no such call; the nudges still say the main part
  }
}

export const NIGHT_NOTE = [
  'Пользователь нажал кнопку «Я спать»: его нет, и до утра он не ответит. Работай сам.',
  '- Не задавай вопросов и не жди подтверждений: выбирай разумный вариант и продолжай.',
  '- Правила проекта в силе. То, на что по ним нужно согласие пользователя, и всё необратимое (удалить чужое, опубликовать, потратить деньги) не делай, а запиши вопросом.',
  '- Разрешения ночью дать некому, на запрос придёт отказ. Тогда обойдись без этого или займись другой частью задачи.',
  '- Вопросы собери в конце последнего ответа под заголовком «Вопросы на потом», нумерованным списком. Перенеси в него и прежние, на которые нет ответа. Каждый должен быть понятен без остального чата.',
  '- Когда задача сделана полностью, последней строкой ответа напиши ГОТОВО.',
].join('\n')

export const DAY_NOTE =
  'Пользователь вернулся, ночной режим выключен. Снова можно спрашивать его и ждать ответа, писать ГОТОВО больше не нужно. Прежние слова о том, что его нет, уже не действуют, даже если они есть в системной инструкции.'

export const AWAY_ANSWER =
  'Пользователь спит и не ответит. Выбери разумный вариант сам, запиши этот вопрос в «Вопросы на потом» и продолжай работу.'

export const NO_ONE_TO_ALLOW =
  'Пользователь спит, разрешить некому. Обойдись без этого или займись другой частью задачи, а что нужно разрешить, запиши в «Вопросы на потом».'

export const NUDGE =
  'Пользователь спит. Если задача не закончена, продолжай сам, не дожидаясь ответа: прими разумное решение, а вопрос запиши в «Вопросы на потом». Если всё сделано или дальше без него никак, напиши последней строкой ГОТОВО.'

// The band numbers the questions of the whole night, which may come from
// several replies; people answer by those numbers.
export const questionsNote = (questions: readonly string[]) =>
  [
    'Над полем ввода пользователь видит «Вопросы на потом» под этими номерами и может отвечать по ним:',
    ...questions.map((question, i) => `${i + 1}. ${preview(question, 300)}`),
  ].join('\n')

const limitText = ({ kind, percent, resetsAt }: Near, t: number) =>
  `${kind === 'five_hour' ? 'окно 5 часов' : labelOf(kind).toLowerCase()} на ${percent}% (сброс ${formatIn(resetsAt - t)})`

// What Claude should know before it starts something big. `goesOn`: whether
// the work picks itself up after the reset; `isHere`: there is someone to tell.
export function nearNote(near: readonly Near[], t: number, { goesOn, isHere }: { goesOn: boolean; isHere: boolean }): string {
  return [
    `Лимиты подписки пользователя на исходе: ${near.map(limit => limitText(limit, t)).join(', ')}.`,
    'Не начинай сейчас большое (пачку помощников, длинный прогон): доведи начатое до места, где можно остановиться, и сохрани сделанное.',
    ...(isHere ? ['Если пользователь попросит большое, скажи ему об этом и предложи начать после сброса.'] : []),
    goesOn
      ? 'Если лимит кончится, после сброса работа продолжится сама, поэтому не спеши и не урезай качество.'
      : 'Если лимит кончится, работа встанет, пока пользователь не напишет сам.',
  ].join(' ')
}
