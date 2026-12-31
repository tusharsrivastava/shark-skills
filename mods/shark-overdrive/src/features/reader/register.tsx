import type { CommandRunInput, EngineInterface as Engine, On } from 'claude-code'
import { iconSet, type Icons } from '../../ui/icons'
import { GREEN } from '../../ui/palette'
import { type El, widthFor } from '../../ui/panel'
import { hasTypst, typesetDoc } from './typeset-run'
import { drawDoc } from '../../views/reader/doc'
import { rowId, rowOf, splitBlocks } from '../../model/doc-parts'
import { type Block, parseMarkdown } from '../../model/markdown'
import { docPath, isMarkdown } from '../../model/path'
import { isIterm, pagesAllowed, type ReaderMode, type Terminal } from '../../model/pictures'
import { fitsDrawing, type PngInfo, type TypesetPart } from '../../model/png'
import { imagesOf } from './images'
import { readReading, updateReading } from './state'

const READ_COMMAND = 'shark-read'
const MAX_CHARS = 200_000

let I: Icons = iconSet('nerd')
let mode: ReaderMode = 'auto'
const widthOf = (columns: number | undefined) => widthFor(columns, 120, 6)

const SHOW_TOOL = 'show_document'
const SHOW_TOOL_MATCH = new RegExp(`^mcp__shark-overdrive__${SHOW_TOOL}$`)
const SHOW_DESCRIPTION = [
  "Shows a Markdown file to the person in the shark document reader, typeset in the transcript, with a band to comment section by section.",
  'Use it when the person asks to show, open, display or read a Markdown (.md) file. Not for other files, and not to read a file for yourself (use Read).',
  'After the call, do not repeat the document in your reply: say in one line that it is open.',
].join(' ')

/**
 * Registers the `/shark-read` command, and the `show_document` tool when `showFiles` is true.
 * A failed registration goes to the log.
 */
export async function startReader($: Engine, showFiles: boolean) {
  try {
    await $.command.register({ name: READ_COMMAND, description: 'Read a Markdown file as a document; review it section by section', argumentHint: '<file.md>' })
  } catch (error) {
    $.ui.log(`shark-overdrive: /${READ_COMMAND} not registered: ${String(error)}`)
  }
  if (!showFiles) return
  try {
    await $.tool.register({
      name: SHOW_TOOL,
      description: SHOW_DESCRIPTION,
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'The Markdown file: absolute, or relative to the working directory.' } }, required: ['path'] },
      isDeferred: false,
    })
  } catch (error) {
    $.ui.log(`shark-overdrive: ${SHOW_TOOL} not registered: ${String(error)}`)
  }
}

const openDoc = async ($: Engine, e: CommandRunInput) => {
  const arg = e.args.trim()
  if (arg === '') return { text: `Usage: /${READ_COMMAND} <file.md>. Example: /${READ_COMMAND} docs/spec.md` }
  return { text: (await openFile($, arg)).text }
}

/** Opens `arg` in the reader; `ok` is false when the file is missing or too large. */
async function openFile($: Engine, arg: string): Promise<{ ok: boolean; text: string }> {
  const path = docPath(arg, await $.session.cwd())
  const shown = arg.replace(/^@/, '')
  if (!(await $.fs.exists(path))) return { ok: false, text: `no file ${arg}` }
  const source = await $.fs.read(path)
  if (source.length > MAX_CHARS) return { ok: false, text: `${arg} is over ${MAX_CHARS / 1000}k characters; open a smaller file.` }
  const id = `doc-${Date.now()}`
  const parts = (await picturesOut($)) && (await hasTypst($)) ? splitBlocks(parseMarkdown(source).blocks).length : 1
  await updateReading($, r => ({ docs: { ...r.docs, [id]: { path: shown, source, file: path, parts } }, active: id, selected: 0 }))
  for (let part = 0; part < parts; part += 1) await $.ui.place({ id: rowId(id, part) })
  return { ok: true, text: `reading ${shown}. The band above the prompt picks a section; c starts a comment.${await itermNote($)}` }
}

/** Lists the real paths of the session root and its added directories, which `show_document` may open (decision 4919). */
async function sessionDirectories($: Engine): Promise<string[]> {
  const { value } = await $.state.get({ plugin: 'engine', key: 'rules' })
  const added = value === undefined ? [] : value.directories.map(d => d.path)
  const real: string[] = []
  for (const dir of [await $.session.root(), ...added]) {
    const stat = await $.fs.stat(dir, { resolve: true }).catch(() => undefined)
    if (stat?.realPath !== undefined) real.push(stat.realPath.replace(/\/+$/, ''))
  }
  return real
}

/** Tells whether `path`, with every link followed, is inside the session's directories. */
async function isInsideSession($: Engine, path: string): Promise<boolean> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  const real = stat?.realPath
  if (real === undefined) return false
  return (await sessionDirectories($)).some(dir => real === dir || real.startsWith(`${dir}/`))
}

/** Opens a Markdown path inside the session in the reader; refuses any other path with the reason. */
async function showTool($: Engine, path: unknown) {
  if (typeof path !== 'string' || path.trim() === '') return { deny: `${SHOW_TOOL} needs a path.` }
  if (!isMarkdown(path)) return { deny: `${SHOW_TOOL} opens Markdown files only; show ${path} the usual way.` }
  if (!(await isInsideSession($, docPath(path, await $.session.cwd())))) {
    return { deny: `${SHOW_TOOL} opens files inside the project or its added directories only; ${path} is not one, or does not exist.` }
  }
  const opened = await openFile($, path)
  return opened.ok ? { result: `${opened.text} It is open in the transcript; do not repeat it.` } : { deny: opened.text }
}

async function terminalOf($: Engine): Promise<Terminal> {
  return {
    program: (await $.env.get('TERM_PROGRAM')) ?? '',
    term: (await $.env.get('TERM')) ?? '',
    lcTerminal: (await $.env.get('LC_TERMINAL')) ?? '',
  }
}

/** Tells whether pictures may go out in this terminal, by the reader setting. */
const picturesOut = async ($: Engine) => pagesAllowed(mode, await terminalOf($))

type Pictures = { images: Record<string, PngInfo>; typeset: TypesetPart[] | null }

/** Drops the pictures that do not fit in one drawing: first the typeset pages, then the images of the text view. */
function fitPictures($: Engine, path: string, { images, typeset }: Pictures): Pictures {
  if (typeset !== null && fitsDrawing(typeset.flatMap(p => (p.kind === 'image' ? [p.source] : [])))) return { images, typeset }
  if (typeset !== null) $.ui.log(`shark-overdrive: the pages of ${path} are over the picture limit of one drawing; drawn as text`, { to: 'debug' })
  if (fitsDrawing(Object.values(images).flatMap(info => (info === null ? [] : [info.source])))) return { images, typeset: null }
  $.ui.log(`shark-overdrive: the images of ${path} are over the picture limit of one drawing; drawn as labels`, { to: 'debug' })
  return { images: {}, typeset: null }
}

/** Reads the images of the blocks and typesets them, as far as the pictures fit in one drawing. */
async function picturesOf($: Engine, doc: { path: string; file?: string }, blocks: Block[], width: number): Promise<Pictures> {
  if (!(await picturesOut($))) return { images: {}, typeset: null }
  const images = await imagesOf($, doc.file ?? docPath(doc.path, await $.session.root()), blocks)
  const paths = Object.fromEntries(Object.entries(images).map(([src, info]) => [src, info?.path ?? null]))
  return fitPictures($, doc.path, { images, typeset: await typesetDoc($, blocks, width, paths) })
}

async function itermNote($: Engine) {
  return mode === 'typeset' && isIterm(await terminalOf($)) ? ' It is drawn as text: iTerm2 cannot scroll page pictures.' : ''
}

/**
 * Registers the reader: the `/shark-read` command, the document row in the transcript, and the review band.
 * The band closes when the user sends a message that is not a comment on the open document.
 *
 * @param on - The engine's event registrar.
 * @param icons - The icon set name.
 * @param readerMode - `auto`, `typeset` or `text`.
 * @param showFiles - True to let the model open files with `show_document`.
 */
export const registerReader = (on: On, icons: string, readerMode: ReaderMode, showFiles: boolean) => {
  I = iconSet(icons)
  mode = readerMode

  if (showFiles)
    on('tool.run', { tool: SHOW_TOOL_MATCH }, ($, e) => showTool($, (e as { path?: unknown }).path)).catch(() => ({
      deny: `${SHOW_TOOL} failed; see the debug log. Show the file the usual way.`,
    }))

  on('command.run', { command: READ_COMMAND }, openDoc).catch(($, e, next) =>
    next.called ? next(e) : { text: `/${READ_COMMAND} failed; see the debug log.` },
  )

  on('ui.render', { component: 'Placed' }, async ($, e, next) => {
    const row = rowOf(e.props.id)
    if (e.props.plugin !== 'shark-overdrive' || row === null) return next(e)
    const doc = (await readReading($)).docs[row.doc]
    if (doc === undefined) return next(e)
    const parsed = parseMarkdown(doc.source)
    const words = doc.source.split(/\s+/).filter(w => w !== '').length
    const parts = doc.parts ?? 1
    const blocks = parts > 1 ? (splitBlocks(parsed.blocks)[row.part] ?? []) : parsed.blocks
    const width = widthOf(e.viewport?.columns)
    const pictures = await picturesOf($, doc, blocks, width)
    const view = { path: doc.path, title: parsed.title, blocks, sections: parsed.sections, words, part: row.part, parts, ...pictures }
    return drawDoc($.ui.resolve(e) as El, I, view, width)
  })

  on('prompt.submit', async ($, e, next) => {
    const reading = await readReading($)
    const doc = reading.active === null ? undefined : reading.docs[reading.active]
    if (doc !== undefined && !e.text.includes(`On ${doc.path}`)) await updateReading($, r => ({ ...r, active: null }))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.plugin !== 'shark-overdrive' || e.props.hasSurvey) return next(e)
    const reading = await readReading($)
    const doc = reading.active === null ? undefined : reading.docs[reading.active]
    if (doc === undefined) return next(e)
    const { Box, Text, Button, Select } = $.ui.resolve(e)
    const sections = parseMarkdown(doc.source).sections
    const current = sections[Math.min(reading.selected, sections.length - 1)]
    const comment = () => {
      const where = current === undefined ? '' : current.num !== '' ? ` §${current.num} (${current.title})` : ` "${current.title}"`
      void $.prompt.fill({ text: `On ${doc.path}${where}: `, mode: 'append' })
    }
    return (
      <Box flexDirection="row" gap={2}>
        <Text color={GREEN} wrap="truncate-end">{`${I.next} reading ${doc.path}`}</Text>
        {sections.length > 0 ? (
          <Select
            key="section"
            label="§"
            options={sections.map((s, i) => ({ value: String(i), label: s.num !== '' ? `${s.num} · ${s.title}` : s.title }))}
            value={String(Math.min(reading.selected, sections.length - 1))}
            onSelect={(value: string) => void updateReading($, r => ({ ...r, selected: Number(value) }))}
          />
        ) : null}
        <Button key="comment" hotkey="c" plain label="comment" onPress={comment} />
        <Button key="done" hotkey="x" plain dimColor label="done" onPress={() => void updateReading($, r => ({ ...r, active: null }))} />
      </Box>
    )
  })
}
