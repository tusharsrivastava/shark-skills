import { atom, read, update } from 'claude-code'
import type { CommandRunInput, EngineInterface, On, RenderChildren } from 'claude-code'

import type { Activity, Board, Gate, Lane, Question } from '../types'
import { ACCENT, AMBER, BASELINE, CORAL, DEEP, GREEN, MUTED, SEPARATOR, STEEL, VIOLET } from './palette'
import { facts, modeWord, prettyModel } from './facts'
import { iconSet, type Icons } from './icons'
import { bucketOf, KEEP_BUCKETS } from './sonar'
import { laneName } from './format'
import { EMPTY_HEALTH, runHealth, sharkDataDir, switchScope } from './health'
import { EMPTY_GRADES, nextTab, overviewTab, refreshGrades } from './grades'
import { healthModel, healthPanel } from './health-view'
import { panel, type El, type PanelSpec } from './panel'
import { lanesPanel, sessionPanel, sonarRow, topHeader, waitingPanel, widgetLine } from './panel-views'

// The side panel (`/shark-pane`): stacked blocks, like split panes in an IDE.
// Waiting for you (questions of the latest reply and the handoff file), Lanes
// (optional: the agents that run), and the Session footer (sonar chart of tool
// calls, last gate, changed files). A view only: every row comes from the
// transcript, the handoff file, agent and tool events, or git.

type Engine = EngineInterface

const PANE = 'shark-board'
export const PANE_COMMAND = 'shark-pane'


// Drawn state lives in $.state, so a hot reload keeps it (types/index.d.ts).
// Change a shape tag when its type changes: an older stored value then reads
// as the initial one.
const EMPTY_BOARD: Board = { questions: [], next: [], queue: 0, handoffPath: null, branch: null, changed: null }
const boardState = atom({ plugin: 'shark-overdrive', key: 'board' } as const, EMPTY_BOARD, { shape: 'board-1' })
const gateState = atom({ plugin: 'shark-overdrive', key: 'gate' } as const, null as Gate | null, { shape: 'gate-1' })
const laneState = atom({ plugin: 'shark-overdrive', key: 'lanes' } as const, [] as Lane[], { shape: 'lanes-1' })
// A colour between two hex colours: t = 0 gives a, t = 1 gives b.

// The same stored value health.ts writes: the validator reads a state source
// only from an atom declared in the file that uses it.
const healthState = atom({ plugin: 'shark-overdrive', key: 'health' } as const, EMPTY_HEALTH, { shape: 'health-1' })
const gradesState = atom({ plugin: 'shark-overdrive', key: 'grades' } as const, EMPTY_GRADES, { shape: 'grades-1' })
const activityState = atom({ plugin: 'shark-overdrive', key: 'activity' } as const, {} as Activity, { shape: 'activity-1' })

// ---- Sonar: tool calls per 10 s, drawn as a braille chart --------------------


// Counts one tool call in its 10 s bucket and drops buckets older than an hour.
async function countCall($: Engine) {
  const now = bucketOf(Date.now())
  await update($, activityState, prev => {
    const next: Activity = {}
    for (const [k, v] of Object.entries(prev)) if (Number(k) > now - KEEP_BUCKETS) next[k] = v
    next[String(now)] = (next[String(now)] ?? 0) + 1
    return next
  })
}


// ---- Questions: the kit's decisions store ------------------------------------

// The open entries of `.shark/decisions.jsonl`, read with the kit's own script, so the kit stays the one source
// (owner decision 2026-11-29). The pane read questions from the replies before: it showed answered questions and
// missed questions written in another style.
const DECISIONS = 'skills/handoff/scripts/decisions.mjs'

/** A shell command that runs the decisions script, so the store may have changed. */
export const touchesStore = (command: string) => /\bdecisions\.mjs\b/.test(command)
const HEALTH_SCRIPT = 'skills/code-health/scripts/health.mjs'

/** The questions in `decisions.mjs list --open --json` output; none for output that is not that list. */
export function storeQuestions(json: string): Question[] {
  try {
    const list: unknown = JSON.parse(json)
    if (!Array.isArray(list)) return []
    return list
      .filter((d): d is { id: string; question: string; status: string; recommend?: string } => typeof d?.id === 'string' && typeof d?.question === 'string')
      .map(d => ({ id: d.id, text: d.question, isDefault: d.status === 'default', ...(d.recommend ? { recommend: d.recommend } : {}) }))
  } catch {
    return []
  }
}

async function questionsFromStore($: Engine): Promise<Question[]> {
  try {
    const kit = await sharkDataDir($)
    if (kit === null) return []
    const ran = await $.process.run(['node', `${kit.root}/${DECISIONS}`, 'list', '--open', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    if (ran.exitCode !== 0) $.ui.log(`shark-overdrive: decisions list exit ${ran.exitCode}: ${ran.stderr.slice(0, 200)}`, { to: 'debug' })
    return ran.exitCode === 0 ? storeQuestions(ran.stdout) : []
  } catch (error) {
    $.ui.log(`shark-overdrive: decisions not read: ${String(error)}`, { to: 'debug' })
    return []
  }
}

// ---- The handoff file ---------------------------------------------------------

// The handoff file's Next items and Queue size from the kit (`health.mjs handoff --json`), or null without one. The
// kit owns the handoff format; the pane parsed the file itself before (owner decision 2026-11-29).
export function handoffOf(json: string): { path: string; next: string[]; queue: number } | null {
  try {
    const h = (JSON.parse(json) as { handoff?: unknown }).handoff as { path?: unknown; next?: unknown; queue?: unknown } | null | undefined
    if (h === null || h === undefined || typeof h.path !== 'string' || !Array.isArray(h.next) || typeof h.queue !== 'number') return null
    return { path: h.path, next: h.next.filter((n): n is string => typeof n === 'string'), queue: h.queue }
  } catch {
    return null
  }
}

async function handoffFacts($: Engine) {
  try {
    const kit = await sharkDataDir($)
    if (kit === null) return null
    const ran = await $.process.run(['node', `${kit.root}/${HEALTH_SCRIPT}`, 'handoff', '--json'], { cwd: await $.session.root(), timeoutMs: 10_000 })
    return ran.exitCode === 0 ? handoffOf(ran.stdout) : null
  } catch {
    return null // No kit, or it failed: the handoff shows as none.
  }
}

// Branch and changed-file count, or null when git fails. A failure goes to the
// debug log; the caller keeps the last good values (git fails at times outside
// a command, cause not found yet).
async function gitFacts($: Engine) {
  try {
    const root = await $.session.root()
    const branch = await $.process.run(['git', 'branch', '--show-current'], { cwd: root })
    const status = await $.process.run(['git', 'status', '--porcelain'], { cwd: root })
    if (branch.exitCode === 0 && status.exitCode === 0) {
      return {
        branch: branch.stdout.trim() || '(detached)',
        changed: status.stdout.split('\n').filter(l => l.trim() !== '').length,
        tree: status.stdout,
      }
    }
    $.ui.log(`shark-overdrive: git exit ${branch.exitCode}/${status.exitCode}: ${(branch.stderr || status.stderr).slice(0, 200)}`, { to: 'debug' })
  } catch (error) {
    $.ui.log(`shark-overdrive: git not run: ${String(error)}`, { to: 'debug' })
  }
  return null
}

// Reads every source again. Called when the pane opens, after each main turn,
// and on the `r` key. The pane draws from the state this writes.
export async function refreshBoard($: Engine) {
  const [questions, handoff, git] = await Promise.all([questionsFromStore($), handoffFacts($), gitFacts($)])
  // What code-health did not review: the kit computes it (no analyzer runs); not awaited, so the panel does not wait.
  if (git !== null && sections.includes('health')) void runHealth($, git.tree, false)
  await update($, boardState, prev => ({
    questions,
    next: handoff?.next ?? [],
    queue: handoff?.queue ?? 0,
    handoffPath: handoff?.path ?? null,
    branch: git?.branch ?? prev.branch,
    changed: git?.changed ?? prev.changed,
  }))
}

// The `h` key: run the review and the grade now.
async function rescanHealth($: Engine) {
  const git = await gitFacts($)
  void runHealth($, git?.tree ?? '', true)
  const grades = await read($, gradesState)
  await refreshGrades($, true, grades.tab === 'overview' ? undefined : grades.tab)
}

// ---- Gate names -----------------------------------------------------------------

// The `## Commands` keys of AGENTS.md / CLAUDE.md and their commands, read once
// per module load: `gate:fast` -> `make fast`. Placeholders and `none` are left out.
let commandKeys: { key: string; command: string }[] | undefined

// One `| `key` | `command` | note |` row, or null for a header, a placeholder or `none`.
const commandRow = (row: string) => {
  const cells = row.split('|').map(c => c.trim().replace(/^`|`$/g, ''))
  const key = (cells[1] ?? '').split(' ')[0] ?? ''
  const command = cells[2] ?? ''
  const isKey = /^[a-z][\w:-]*$/.test(key) && key !== 'Key'
  const isCommand = command !== '' && command !== 'none' && !command.startsWith('<')
  return isKey && isCommand ? { key, command } : null
}

// The `## Commands` section of AGENTS.md, else CLAUDE.md, or '' without one.
async function commandsSection($: Engine) {
  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    try {
      if (!(await $.fs.exists(file))) continue
      const section = /^##\s+Commands\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(await $.fs.read(file))?.[1]
      if (section !== undefined) return section
    } catch {
      // Try the next file.
    }
  }
  return ''
}

async function loadCommandKeys($: Engine) {
  const rows = (await commandsSection($)).split('\n').map(commandRow)
  commandKeys = rows.filter((r): r is { key: string; command: string } => r !== null)
}

// Test runners, matched at the start of one command step.
const RUNNERS: [RegExp, string][] = [
  [/^node\b.*\s--test\b/, 'node --test'],
  [/^(npx\s+)?(pytest|vitest|jest|mocha)\b/, '$2'],
  [/^go\s+test\b/, 'go test'],
  [/^cargo\s+test\b/, 'cargo test'],
  [/^(npm|pnpm|yarn)(\s+run)?\s+test\b/, '$1 test'],
  [/^make\s+(fast|test|check)\b/, 'make $1'],
]

// The symbolic name of the gate a Bash command runs, or null when it runs none.
// Only the program each step starts with counts, so a word "gate" inside a
// script or a heredoc is not a gate run.
export const gateName = (command: string): string | null => {
  const steps = command.split(/&&|\|\||;|\n|\|/).map(step =>
    step
      .trim()
      .replace(/^(time\s+)?((\w+=\S*)\s+)*/, '')
      .replace(/^((uv|poetry|pipenv|pdm|hatch)\s+run|bundle\s+exec)\s+/, '')
      .trim(),
  )
  for (const step of steps) {
    if (step === '' || /^cd\b/.test(step)) continue
    const keyed = commandKeys?.find(k => step.startsWith(k.command))
    if (keyed !== undefined) return keyed.key
    for (const [pattern, name] of RUNNERS) {
      const m = pattern.exec(step)
      if (m !== null) return name.replace(/\$(\d)/g, (_, n: string) => m[Number(n)] ?? '')
    }
  }
  return null
}

// ---- Open and the command -----------------------------------------------------

// From the settings: the docked width, and whether the board opens at start.
// The `layout` setting: auto (the terminal's share; framed docked, summary
// inline), compact (52 columns), wide (72), mini (40, the summary without frames).
export type Layout = 'auto' | 'compact' | 'wide' | 'mini'
const LAYOUT_COLUMNS: Record<Layout, number | undefined> = { auto: undefined, compact: 52, wide: 72, mini: 40 }
let layout: Layout = 'auto'
let selectedQuestion = 0 // the Waiting row that `a` answers: the last one clicked

// The Waiting prompts (owner, 2026-11-29): a click asks Claude to explain the
// question; `a` adds the answer line. Each goes after what the box holds.
export const explainLine = (q: Question) => `Explain decision ${q.id} (${q.text}): the options, the trade-offs and your recommendation.`
/** The `e` key: every open question explained at once, numbered so that the person can answer by number. */
export const explainAllLine = (qs: readonly Question[]) => {
  const ids = qs.map(q => q.id).join(', ')
  const which = qs.length === 1 ? `the open question (${ids})` : `the ${qs.length} open questions (${ids})`
  return `Explain ${which} of the decisions store. For each, with a number: what it decides and why it is open, the options, the trade-offs, your recommendation, and what happens if I do not answer. End with one line that shows how I can answer all by number.`
}
export const answerLine = (q: Question) => `Answer to decision ${q.id} (${q.text}): `
/** `line` as it is added to a box that holds `box`: on a new line when the box has text. */
export const appended = (box: string, line: string) => (box.trim() === '' || box.endsWith('\n') ? line : `\n${line}`)
let startupPending = false
let startupTries = 3 // a failed open is tried again at a later drawing
let I: Icons = iconSet('nerd')

export async function openBoard($: Engine) {
  await refreshBoard($)
  if (sections.includes('health')) void refreshGrades($, false)
  // Transparent: the terminal's own background shows through, light or dark.
  const columns = LAYOUT_COLUMNS[layout]
  await $.ui.open({ id: PANE, title: 'shark', ...(columns !== undefined ? { columns } : {}), backgroundColor: 'transparent' })
}

async function openAtStartup($: Engine) {
  try {
    await openBoard($)
  } catch (error) {
    startupPending = true
    $.ui.log(`shark-overdrive: board not opened at start: ${String(error)}`)
  }
}

export async function startBoard($: Engine) {
  try {
    await $.command.register({
      name: PANE_COMMAND,
      description: 'Open a shark pane: board (default), or close',
      argumentHint: '[board|close]',
    })
  } catch (error) {
    $.ui.log(`shark-overdrive: /${PANE_COMMAND} not registered: ${String(error)}`)
  }
}

const answerPane = async ($: Engine, e: CommandRunInput) => {
  const arg = e.args.trim().toLowerCase()
  if (arg === 'close') {
    await $.ui.close({ id: PANE })
    return { text: 'shark-overdrive: board closed.' }
  }
  if (arg !== '' && arg !== 'board') {
    return { text: `Usage: /${PANE_COMMAND} [board|close]. Lanes, health, merge and debug come later.` }
  }
  await openBoard($)
  return { text: 'shark-overdrive: board open. ctrl+x tab gives it the keys: 1-9 explain a question, e explain all, a answer one, r refresh.' }
}

// ---- Lanes ----------------------------------------------------------------------

let laneTimer: { cancel: () => void } | undefined


// Called from the module's agent.spawn hook for each agent.
export async function laneStarted($: Engine, subagentType: string, description: string) {
  await update($, laneState, list => [
    ...list.filter((l, i) => l.status === 'running' || i >= list.length - 5),
    { type: subagentType, goal: description, startedAt: Date.now(), status: 'running' as const },
  ])
  // Keep the elapsed minutes moving while a lane runs.
  if (laneTimer === undefined) laneTimer = $.clock.every(15_000, () => $.ui.invalidate('ui.render'))
}

// Called from the module's agent.report hook: ends the oldest running lane of that type.
export async function laneEnded($: Engine, subagentType: string, status: 'completed' | 'failed' | 'stopped') {
  const list = await update($, laneState, prev => {
    const at = prev.findIndex(l => l.status === 'running' && l.type === subagentType)
    return at < 0 ? prev : prev.map((l, i) => (i === at ? { ...l, status, endedAt: Date.now() } : l))
  })
  if (Array.isArray(list) && !list.some((l: Lane) => l.status === 'running')) {
    laneTimer?.cancel()
    laneTimer = undefined
  }
}

// ---- Drawing --------------------------------------------------------------------

const ago = (at: number) => {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
}


export type Section = 'waiting' | 'health' | 'lanes' | 'session'
let sections: Section[] = ['waiting', 'health', 'session']

export const parseSections = (value: string): Section[] => {
  const known: Section[] = ['waiting', 'health', 'lanes', 'session']
  const picked = value
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter((s): s is Section => (known as string[]).includes(s))
  return picked.length > 0 ? [...new Set(picked)] : ['health', 'waiting', 'session']
}

// The dock's layout, like split panes in an IDE: framed blocks when docked
// (not mini); Session is the footer at its content height; the other blocks
// share the rows above it 1:1 (the first takes the odd row); Health keeps its content height until graded.
export type LayoutInput = {
  placement: string
  layout: Layout
  sections: Section[]
  hasHandoff: boolean
  hasGrades: boolean
  bodyRows: number
}
const HEADER_ROWS = 3 // sentence, legend, line
const UNGRADED_HEALTH_ROWS = 8 // frame, header, rule, one line, live line, rule, footer

export function layoutOf(d: LayoutInput) {
  const isDock = d.placement === 'dock' && d.layout !== 'mini'
  const hasFooter = d.sections.includes('session')
  const top: Section[] = d.sections.filter(name => name !== 'session')
  const order: Section[] = hasFooter ? [...top, 'session'] : top
  const footerRows = hasFooter ? 2 + 2 + 3 + (d.hasHandoff ? 1 : 0) : 0 // frame, header + rule, rows[, next]
  const fixedHealth = top.includes('health') && !d.hasGrades
  const growing = top.filter(name => !(fixedHealth && name === 'health'))
  const room = d.bodyRows - HEADER_ROWS - footerRows - (fixedHealth ? UNGRADED_HEALTH_ROWS : 0)
  const share = growing.length > 0 ? Math.max(4, Math.floor(room / growing.length)) : 0
  // Math.floor leaves room % n rows; the first growing block takes them, so no empty row stays under the footer.
  const extra = growing.length > 0 && share * growing.length < room ? room - share * growing.length : 0
  const heightOf = (name: Section) => (isDock && growing.includes(name) ? share + (name === growing[0] ? extra : 0) : undefined)
  // The host's row count and a block's real height can differ by a row; the last block takes the slack.
  const growsOf = (name: Section) => isDock && name === growing.at(-1)
  return { isDock, order, heightOf, growsOf }
}

const modeColour = () => (!facts.operatorOn ? MUTED : facts.sharkAgents > 0 ? AMBER : STEEL)

export const registerBoard = (on: On, chosen: Layout, openAtStart: boolean, order: Section[], icons: string) => {
  layout = chosen
  I = iconSet(icons)
  startupPending = openAtStart
  sections = order

  // Open at start only in the fullscreen layout, where the pane docks beside the
  // transcript. The first footer drawing says which layout the session has.
  if (openAtStart) {
    on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
      if (startupPending && startupTries > 0 && e.viewport?.isFullscreen === true) {
        startupPending = false
        startupTries -= 1
        // After the drawing: the open writes state, which the engine refuses while it draws.
        $.clock.after(0, () => void openAtStartup($))
      }
      return next(e)
    })
  }

  on('command.run', { command: PANE_COMMAND }, answerPane).catch(($, e, next) =>
    next.called ? next(e) : { text: `shark-overdrive: /${PANE_COMMAND} failed; see the debug log.` },
  )
  // Sonar: count every tool call of the session (observer; never changes a call).
  on('tool.call', async ($, e, next) => {
    try {
      await countCall($)
    } catch {
      // A count lost; the call runs.
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // A Bash call that runs the decisions script: Waiting shows the store at once, not at the end of the turn
  // (seen 2026-11-29: answers recorded mid-turn still showed as open).
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (touchesStore(e.command)) void refreshBoardIfOpen($)
    return ran
  }).catch(($, e, next) => next(e))

  // Observes each gate run: the command, the result, the time. Never changes it.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (commandKeys === undefined) await loadCommandKeys($)
    const name = gateName(e.command)
    if (name === null) return next(e)
    const started = await $.clock.now()
    const ran = await next(e)
    try {
      const ms = (await $.clock.now()) - started
      const gate: Gate = { command: name, isOk: ran.deny === undefined && ran.isError !== true, ms }
      await update($, gateState, () => gate)
    } catch {
      // Observing failed; the call's own result stands.
    }
    return ran
  }).catch(($, e, next) => next(e))

  // The dock: one pane drawn as stacked blocks, like split panes in an IDE.
  // This hook only gathers the data and stacks the panels; each block's look is
  // a PanelSpec from panel-views.tsx or health-view.tsx, drawn by panel().
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el: El = $.ui.resolve(e)
    const board = await read($, boardState)
    const activity = await read($, activityState)
    const health = await read($, healthState)
    const grades = await read($, gradesState)
    const lastGate = await read($, gateState)
    const lanes = await read($, laneState)
    const width = Math.max(20, e.props.bodyColumns - 4)
    const qs = board.questions

    if (e.props.placement === 'widget') {
      return widgetLine(el, I, qs.length, lanes.filter(l => l.status === 'running').length, lastGate)
    }

    // Adds a line after what the box already holds (never replaces it).
    const addLine = async (line: string) => {
      let box = ''
      try {
        box = (await $.prompt.read()).text
      } catch {
        // Unknown box: append as is.
      }
      await $.prompt.fill({ text: appended(box, line), mode: 'append' })
    }
    const onExplain = (i: number, q: Question) => async () => {
      selectedQuestion = i
      $.ui.invalidate('ui.render')
      await addLine(explainLine(q))
    }
    const onAnswer = async () => {
      const i = selectedQuestion < qs.length ? selectedQuestion : 0
      const q = qs[i]
      if (q !== undefined) await addLine(answerLine(q))
    }

    const hm = healthModel(grades, lastGate)
    const specs: Record<Section, () => PanelSpec> = {
      waiting: () => waitingPanel(el, I, { questions: qs, width, selected: selectedQuestion, onExplain, onExplainAll: () => void $.prompt.submit({ text: explainAllLine(qs) }), onAnswer }),
      lanes: () => lanesPanel(el, I, { lanes, now: Date.now(), width }),
      session: () =>
        sessionPanel(el, I, {
          board,
          lastGate,
          working: facts.working,
          width,
          sonar: sonarRow(el, I, { activity, width, isRaster: e.surface === 'terminal' }),
          refresh: <el.Button key="refresh" hotkey="r" plain dimColor label="refresh" onPress={() => void refreshBoard($)} />,
        }),
      health: () =>
        healthPanel(el, I, {
          model: hm,
          grades,
          health,
          width,
          onFix: f => () => void $.prompt.fill({ text: `Fix the code-health finding ${f.file}:${f.line} (${f.ruleId}): ${f.message}`, mode: 'append' }),
          onDetails: () =>
            void $.prompt.submit({
              text: `Give me the full shark code-health analysis of ${hm.repoName}: run the shark:code-health grade and diff reviews, then explain each dimension (quality, architecture, security, known issues), its findings and the fixes, most important first.`,
            }),
          onSetUp: () =>
            void $.prompt.submit({ text: 'Set up shark code health for this project (the code-health part of /shark:init: analyzers, rules and rows), then grade it.' }),
          onRescan: () => void rescanHealth($),
          onScope: () => void gitFacts($).then(git => switchScope($, git?.tree ?? '')),
          onTab: () => void nextTab($),
          onOverview: () => void overviewTab($),
        }),
    }

    const lay = layoutOf({
      placement: e.props.placement,
      layout,
      sections,
      hasHandoff: board.handoffPath !== null,
      hasGrades: hm.hasGrades,
      bodyRows: e.props.scroll.bodyRows,
    })
    const frameOf = (name: Section) => ({ framed: lay.isDock, focused: name === 'waiting' && e.props.isFocused, width, height: lay.heightOf(name), grows: lay.growsOf(name) })

    const legendColour: Record<Section, string> = { waiting: AMBER, health: hm.colour, lanes: VIOLET, session: ACCENT }
    const legendName: Record<Section, string> = { waiting: 'waiting', health: 'code health', lanes: 'lanes', session: 'session' }
    const model = prettyModel(await $.session.model().catch(() => '')).toUpperCase() || 'CLAUDE'
    const header = topHeader(el, {
      model,
      working: facts.working,
      mode: modeWord().toUpperCase(),
      modeColour: modeColour(),
      legend: lay.order.map(name => ({ name: legendName[name], colour: legendColour[name] })),
      focused: e.props.isFocused,
      columns: e.props.bodyColumns,
    })

    return (
      <el.Box flexDirection="column" height={lay.isDock ? e.props.scroll.bodyRows : undefined}>
        {header}
        {lay.order.map(name => panel(el, specs[name](), frameOf(name)))}
      </el.Box>
    )
  })
}

// After a main turn: refresh only while the board is open.
export async function refreshBoardIfOpen($: Engine) {
  try {
    const panes = await $.ui.panes()
    if (panes.some(p => p.id === PANE)) {
      await refreshBoard($)
      // The kit answers from its cache for an unchanged HEAD, so this is cheap.
      if (sections.includes('health')) void refreshGrades($, false)
    }
  } catch {
    // The next open refreshes it.
  }
}
