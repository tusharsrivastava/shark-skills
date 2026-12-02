import { atom, read, update } from 'claude-code'
import type { CommandRunInput, EngineInterface, On } from 'claude-code'

import type { Reading } from '../../types'
import { iconSet, type Icons } from '../../src/ui/icons'
import { GREEN } from '../../src/ui/palette'
import type { El } from '../../src/ui/panel'
import { typesetDoc } from '../../src/features/reader/typeset-run'
import { drawDoc, type ImageInfo } from '../../src/views/reader/doc'
import { parseMarkdown, type Block } from '../../src/model/markdown'
import { docPath, isMarkdown } from '../../src/model/path'
import { pngInfo } from './png'

// The document reader: `/shark-read <file.md>` places the drawn document in the
// transcript at full width, typeset as pictures when Typst is there (`reader`
// setting), else as text. While it is open, a band above the prompt picks a
// section and starts a review comment on it (`c`); it closes on `x`, or by
// itself when the user sends a message that is not a comment on the document.

type Engine = EngineInterface

export const READ_COMMAND = 'shark-read'
const MAX_CHARS = 200_000 // a larger file is not read
const EMPTY: Reading = { docs: {}, active: null, selected: 0 }
const readingState = atom({ plugin: 'shark-overdrive', key: 'reading' } as const, EMPTY, { shape: 'reading-1' })

let I: Icons = iconSet('nerd')
export type ReaderMode = 'auto' | 'typeset' | 'text'
let mode: ReaderMode = 'auto'
const widthOf = (columns: number | undefined) => Math.max(40, Math.min(120, (columns ?? 100) - 6))

// The model's tool for "show me <file.md>" (setting `readerShowFiles`): it opens the file as /shark-read does.
export const SHOW_TOOL = 'show_document'
const SHOW_TOOL_MATCH = new RegExp(`^mcp__shark-overdrive__${SHOW_TOOL}$`) // a mod's own tool has no name in the typed list
const SHOW_DESCRIPTION = [
  "Shows a Markdown file to the person in the shark document reader, typeset in the transcript, with a band to comment section by section.",
  'Use it when the person asks to show, open, display or read a Markdown (.md) file. Not for other files, and not to read a file for yourself (use Read).',
  'After the call, do not repeat the document in your reply: say in one line that it is open.',
].join(' ')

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

/** Opens `arg` in the reader; `ok` false when there is no such file or it is too large. */
async function openFile($: Engine, arg: string): Promise<{ ok: boolean; text: string }> {
  const path = docPath(arg, await $.session.cwd())
  const shown = arg.replace(/^@/, '')
  if (!(await $.fs.exists(path))) return { ok: false, text: `shark-overdrive: no file ${arg}` }
  const source = await $.fs.read(path)
  if (source.length > MAX_CHARS) return { ok: false, text: `shark-overdrive: ${arg} is over ${MAX_CHARS / 1000}k characters; open a smaller file.` }
  const id = `doc-${Date.now()}`
  await update($, readingState, r => ({ docs: { ...r.docs, [id]: { path: shown, source, file: path } }, active: id, selected: 0 }))
  await $.ui.place({ id })
  return { ok: true, text: `shark-overdrive: reading ${shown}. The band above the prompt picks a section; c starts a comment.${await itermNote($)}` }
}

/**
 * The directories that the model's tool may open files from (decision 4919): the session root, and the directories added
 * to the session, as the engine states them (`rules.directories`). The engine keeps no list when the rules are held on
 * another machine or are too large (`undefined`): then the root alone. Each is resolved like the file is.
 */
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

/** True when `path` leads, every link followed, to a place inside the session's directories; a path that leads nowhere is not. */
async function isInsideSession($: Engine, path: string): Promise<boolean> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  const real = stat?.realPath
  if (real === undefined) return false
  return (await sessionDirectories($)).some(dir => real === dir || real.startsWith(`${dir}/`))
}

/** The tool call: a Markdown path inside the session opens in the reader; anything else is refused with the reason. */
async function showTool($: Engine, path: unknown) {
  if (typeof path !== 'string' || path.trim() === '') return { deny: `${SHOW_TOOL} needs a path.` }
  if (!isMarkdown(path)) return { deny: `${SHOW_TOOL} opens Markdown files only; show ${path} the usual way.` }
  if (!(await isInsideSession($, docPath(path, await $.session.cwd())))) {
    return { deny: `${SHOW_TOOL} opens files inside the project or its added directories only; ${path} is not one, or does not exist.` }
  }
  const opened = await openFile($, path)
  return opened.ok ? { result: `${opened.text} It is open in the transcript; do not repeat it.` } : { deny: opened.text }
}

// ---- When pictures are sent ---------------------------------------------------

/** Terminals that draw a picture without asking: kitty and Ghostty. */
const quietTerminal = (program: string, term: string) => program === 'ghostty' || term.includes('kitty') || term.includes('ghostty')

/**
 * Pictures (typeset pages, document images) go out only where no prompt can stop
 * the session: `auto` sends them to kitty and Ghostty only; iTerm2 first asks
 * "Allow Terminal-Initiated Display?", which held a session on 2026-11-27, so
 * there `auto` draws text. `typeset` is the user's opt-in; `text` never sends one.
 */
async function picturesAllowed($: Engine): Promise<boolean> {
  if (mode === 'text') return false
  if (mode === 'typeset') return true
  const program = ((await $.env.get('TERM_PROGRAM')) ?? '').toLowerCase()
  const term = ((await $.env.get('TERM')) ?? '').toLowerCase()
  return quietTerminal(program, term)
}

/** The one line an iTerm2 user needs before opting in to pictures. */
async function itermNote($: Engine) {
  const program = ((await $.env.get('TERM_PROGRAM')) ?? '').toLowerCase()
  return mode === 'typeset' && program === 'iterm.app'
    ? ' iTerm2 asks "Allow Terminal-Initiated Display?": tick Remember my choice, then press Yes, once.'
    : ''
}

// ---- Images: local PNGs next to the document --------------------------------

/** The local PNG images of a document, by their `src`; others (remote, not PNG) are null: alt text. */
async function imagesOf($: Engine, doc: string, blocks: Block[]) {
  const dir = doc.slice(0, doc.lastIndexOf('/'))
  const out: Record<string, ImageInfo> = {}
  for (const b of blocks) {
    if (b.kind !== 'image' || b.src in out) continue
    out[b.src] = /^[a-z]+:/i.test(b.src) ? null : await pngInfo($, b.src.startsWith('/') ? b.src : `${dir}/${b.src.replace(/^\.\//, '')}`)
  }
  return out
}

export const registerReader = (on: On, icons: string, readerMode: ReaderMode, showFiles: boolean) => {
  I = iconSet(icons)
  mode = readerMode

  if (showFiles)
    on('tool.run', { tool: SHOW_TOOL_MATCH }, ($, e) => showTool($, (e as { path?: unknown }).path)).catch(() => ({
      deny: `${SHOW_TOOL} failed; see the debug log. Show the file the usual way.`,
    }))

  on('command.run', { command: READ_COMMAND }, openDoc).catch(($, e, next) =>
    next.called ? next(e) : { text: `shark-overdrive: /${READ_COMMAND} failed; see the debug log.` },
  )

  // The document row in the transcript.
  on('ui.render', { component: 'Placed' }, async ($, e, next) => {
    if (e.props.plugin !== 'shark-overdrive' || !e.props.id.startsWith('doc-')) return next(e)
    const doc = (await read($, readingState)).docs[e.props.id]
    if (doc === undefined) return next(e)
    const parsed = parseMarkdown(doc.source)
    const words = doc.source.split(/\s+/).filter(w => w !== '').length
    // No picture goes to a terminal that would stop to ask (see picturesAllowed).
    const pictures = await picturesAllowed($)
    const images = pictures ? await imagesOf($, doc.file ?? docPath(doc.path, await $.session.root()), parsed.blocks) : {}
    const width = widthOf(e.viewport?.columns)
    const paths = Object.fromEntries(Object.entries(images).map(([src, info]) => [src, info?.path ?? null]))
    const typeset = pictures ? await typesetDoc($, parsed.blocks, width, paths) : null
    const view = { path: doc.path, title: parsed.title, blocks: parsed.blocks, sections: parsed.sections, words, images, typeset }
    return drawDoc($.ui.resolve(e) as El, I, view, width)
  })

  // The band closes by itself when the user sends a message that is not a
  // comment on the open document ("On <path> …").
  on('prompt.submit', async ($, e, next) => {
    const reading = await read($, readingState)
    const doc = reading.active === null ? undefined : reading.docs[reading.active]
    if (doc !== undefined && !e.text.includes(`On ${doc.path}`)) await update($, readingState, r => ({ ...r, active: null }))
    return next(e)
  }).catch(($, e, next) => next(e))

  // The review band, while a document is open.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.plugin !== 'shark-overdrive' || e.props.hasSurvey) return next(e)
    const reading = await read($, readingState)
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
            onSelect={(value: string) => void update($, readingState, r => ({ ...r, selected: Number(value) }))}
          />
        ) : null}
        <Button key="comment" hotkey="c" plain label="comment" onPress={comment} />
        <Button key="done" hotkey="x" plain dimColor label="done" onPress={() => void update($, readingState, r => ({ ...r, active: null }))} />
      </Box>
    )
  })
}
