import type { EngineInterface } from 'claude-code'

// A mod can send text alone. The engine, though, writes each picture of a
// message into the session's folder of temporary files before any mod hears of
// the message, held or not; Claude may read there without asking. So a message
// put off keeps the paths, and Claude opens the pictures itself.

// The picture was written as the message came, not some time before.
const JUST_NOW_MS = 60_000

async function listOf($: EngineInterface, folder: string) {
  return $.fs.list(folder).catch(() => [])
}

async function folderOf($: EngineInterface): Promise<string | null> {
  const id = await $.session.id()
  const places = [await $.env.get('CLAUDE_CODE_TMPDIR'), await $.env.get('TEMP'), await $.env.get('TMPDIR'), '/tmp']
  for (const place of places) {
    if (place === undefined || place === '') continue
    for (const root of (await listOf($, place)).filter(({ name }) => /^claude(-\d+)?$/.test(name))) {
      for (const project of await listOf($, `${place}/${root.name}`)) {
        const folder = `${place}/${root.name}/${project.name}/${id}/images`
        if ((await listOf($, folder)).length > 0) return folder
      }
    }
  }
  return null
}

// Copies of the message's `count` pictures, for a later one may take the name
// of an earlier one. Fewer come back if they are not to be found.
export async function keepPictures($: EngineInterface, count: number, t: number): Promise<string[]> {
  const folder = count > 0 ? await folderOf($) : null
  if (folder === null) return []

  const fresh: { name: string; number: number }[] = []
  for (const { name } of await listOf($, folder)) {
    const number = Number(/^(\d+)\.\w+$/.exec(name)?.[1] ?? NaN)
    if (Number.isNaN(number)) continue
    const { mtimeMs } = await $.fs.stat(`${folder}/${name}`)
    if (Math.abs(t - mtimeMs) < JUST_NOW_MS) fresh.push({ name, number })
  }

  const kept: string[] = []
  for (const { name } of fresh.sort((a, b) => a.number - b.number).slice(-count)) {
    const copy = `${folder}/later-${t}-${name}`
    await $.fs.write(copy, await $.fs.read(`${folder}/${name}`, { as: 'bytes' }))
    kept.push(copy)
  }
  return kept
}

// The message as it goes, with a line for each picture still there.
export async function withPictures($: EngineInterface, text: string, pictures: readonly string[] = []): Promise<string> {
  const lines: string[] = []
  for (const path of pictures) {
    const isThere = await $.fs.stat(path).then(() => true, () => false)
    lines.push(isThere ? `[Скриншот к этому сообщению, открой его: ${path}]` : '[К этому сообщению был скриншот, но он не сохранился]')
  }
  return [text, lines.join('\n')].filter(part => part !== '').join('\n\n')
}
