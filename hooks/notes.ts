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
  'Пользователь нажал кнопку «Я спать»: до утра он не ответит. Работай сам.',
  '- Сообщения, которые ещё придут от него, это задания на ночь, а не знак, что он вернулся: о возвращении придёт отдельная заметка.',
  '- Не задавай вопросов и не жди подтверждений: выбирай разумный вариант и продолжай.',
  '- Лимиты не экономь и сброса не жди: если лимит кончится, работа после сброса продолжится сама.',
  '- Правила проекта в силе. Необратимое (удалить не своё, запушить, опубликовать, отправить кому-то, потратить деньги) и то, на что по правилам нужно согласие пользователя, делай, только если он сам прямо поручил именно это. Иначе подготовь всё до последнего шага и запиши вопросом.',
  '- Разрешения ночью дать некому, на запрос придёт отказ. Тогда обойдись без этого или займись другой частью задачи.',
  '- Вопросы собери в конце последнего ответа под заголовком «Вопросы на потом», нумерованным списком. Перенеси в него и прежние, на которые нет ответа. Каждый должен быть понятен без остального чата.',
  '- Когда сделано всё, что можно без него, напиши ГОТОВО отдельной последней строкой ответа.',
].join('\n')

export const DAY_NOTE =
  'Пользователь вернулся, ночной режим выключен. Снова можно спрашивать его и ждать ответа, писать ГОТОВО больше не нужно. Прежние слова о том, что его нет, уже не действуют.'

// 0.10 had an autonomous mode, written into the system prompt.
export const NO_MORE_ALONE =
  'Пользователь на месте, автономный режим выключен: его снова можно спрашивать и ждать ответа. Указание работать без него, если оно осталось в системной инструкции, больше не действует.'

export const AWAY_ANSWER =
  'Пользователь спит и не ответит. Если речь о необратимом или о том, на что нужно его согласие, не делай этого и займись другим, остальное реши сам. Вопрос запиши в «Вопросы на потом» и продолжай работу.'

export const NO_ONE_TO_ALLOW =
  'Пользователь спит, разрешить некому. Обойдись без этого или займись другой частью задачи, а что нужно разрешить, запиши в «Вопросы на потом».'

export const NUDGE =
  'Пользователь спит. Если в его задаче ещё есть что делать, продолжай, не дожидаясь ни ответа, ни сброса лимита: обычные решения принимай сам, а необратимое и то, на что нужно его согласие, не делай и запиши в «Вопросы на потом». Если всё сделано или дальше без него никак, новой работы не придумывай: коротко скажи, что осталось, и отдельной последней строкой напиши ГОТОВО.'

// The band numbers the questions of the whole night, which may come from
// several replies; people answer by those numbers.
export const questionsNote = (questions: readonly string[]) =>
  [
    'Над полем ввода пользователь видит «Вопросы на потом» под этими номерами и может отвечать по ним. Это твои же вопросы, а не слова пользователя и не его согласие:',
    ...questions.map((question, i) => `${i + 1}. ${preview(question, 300)}`),
  ].join('\n')

const limitText = ({ kind, percent, resetsAt }: Near, t: number) =>
  `${kind === 'five_hour' ? 'окно 5 часов' : labelOf(kind).toLowerCase()} на ${percent}% (сброс ${formatIn(resetsAt - t)})`

// What Claude should know before it starts something big. `goesOn`: whether
// the work picks itself up after the reset; `isHere`: there is someone to tell.
export function nearNote(near: readonly Near[], t: number, { goesOn, isHere }: { goesOn: boolean; isHere: boolean }): string {
  return [
    `Лимиты подписки пользователя на исходе: ${near.map(limit => limitText(limit, t)).join(', ')}. После сброса это предупреждение не действует.`,
    'Начатое продолжай как обычно и качество не урезай, только сохраняй сделанное по ходу.',
    isHere
      ? 'Перед действительно большим (пачка помощников, прогон на часы) один раз скажи пользователю, сколько осталось, и пусть решит он.'
      : 'Не останавливайся и не жди сброса, только пачку помощников сейчас не запускай: лимит оборвёт их всех.',
    goesOn
      ? 'Если лимит кончится, после сброса работа продолжится сама.'
      : 'Если лимит кончится, работа встанет, пока пользователь не напишет сам.',
  ].join(' ')
}
