import { atom, read, update } from 'claude-code'
import type { CommandRunInput, EngineInterface, On, RenderChildren } from 'claude-code'

import type { Activity, Board, Lane, Question } from '../types'
import { ACCENT, AMBER, BASELINE, CORAL, DEEP, GREEN, MUTED, SEPARATOR, STEEL, VIOLET } from '../src/ui/palette'
import { facts, modeWord, prettyModel } from './facts'
import { iconSet, type Icons } from '../src/ui/icons'
import { bucketOf, KEEP_BUCKETS } from './sonar'
import { laneName } from '../src/model/format'
import { EMPTY_HEALTH, runHealth, sharkDataDir, switchScope } from './health'
import { EMPTY_GRADES, nextTab, overviewTab, refreshAndFollow, refreshGrades } from './grades'
import { fixIssueLine, healthModel, healthPanel } from '../src/views/board/health'
import { panel, type El, type PanelSpec } from '../src/ui/panel'
import { endedLanes, namedLanes, startedLanes } from '../src/model/lanes'
import { liveAgents, oldestRunning, sessionLook } from './session-state'
import { lanesPanel, sessionPanel, sonarRow, topHeader, projectPanel, widgetLine, type ProjectTab, type TodoItem } from './panel-views'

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

/** The format of an id that the kit's `decisions.mjs` makes: `D-<date>-<4 hex>`. */
const STORE_ID = /^D-\d{8}-[0-9a-f]{4}$/

/** The questions in `decisions.mjs list --open --json` output; none for output that is not that list. */
export function storeQuestions(json: string): Question[] {
  try {
    const list: unknown = JSON.parse(json)
    if (!Array.isArray(list)) return []
    return list
      .filter((d): d is { id: string; question: string; status: string; recommend?: string } => typeof d?.id === 'string' && STORE_ID.test(d.id) && typeof d?.question === 'string')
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

// The handoff file's Next items and Queue from the kit (`health.mjs handoff --json`), or null without one. The
// kit owns the handoff format; the pane parsed the file itself before (owner decision 2026-11-29).
export function handoffOf(json: string): { path: string; next: string[]; queue: number; queued: string[]; backlog: string[] } | null {
  try {
    const h = (JSON.parse(json) as { handoff?: unknown }).handoff as { path?: unknown; next?: unknown; queue?: unknown; queued?: unknown; backlog?: unknown } | null | undefined
    if (h === null || h === undefined || typeof h.path !== 'string' || !Array.isArray(h.next) || typeof h.queue !== 'number') return null
    const texts = (list: unknown) => (Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string') : [])
    return { path: h.path, next: texts(h.next), queue: h.queue, queued: texts(h.queued), backlog: texts(h.backlog) }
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
    queued: handoff?.queued ?? [],
    backlog: handoff?.backlog ?? [],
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

// ---- Gate ------------------------------------------------------------------------

// The kit records each test run (hooks/test-results.mjs) and the grade carries its state; the pane only draws it.
// After a Bash call it looks if the record changed, so a gate run shows at once.
let testsFile: string | null | undefined
let testsSeen = ''
async function refreshIfTested($: Engine) {
  try {
    if (!(await boardIsOpen($))) return
    if (testsFile === undefined) {
      const root = await $.session.root()
      const ran = await $.process.run(['git', 'rev-parse', '--git-path', 'shark-health/tests.json'], { cwd: root })
      const file = ran.stdout.trim()
      testsFile = ran.exitCode === 0 ? (file.startsWith('/') ? file : `${root}/${file}`) : null
    }
    if (testsFile === null || !(await $.fs.exists(testsFile))) return
    const text = await $.fs.read(testsFile)
    if (text === testsSeen) return
    testsSeen = text
    await refreshGrades($, false)
  } catch {
    // The next turn end refreshes it.
  }
}

// ---- Open and the command -----------------------------------------------------

// From the settings: the docked width, and whether the board opens at start.
// The `layout` setting: auto (the terminal's share; framed docked, summary
// inline), compact (52 columns), wide (72), mini (40, the summary without frames).
export type Layout = 'auto' | 'compact' | 'wide' | 'mini'
const LAYOUT_COLUMNS: Record<Layout, number | undefined> = { auto: undefined, compact: 52, wide: 72, mini: 40 }
let layout: Layout = 'auto'
let selectedQuestion = 0 // the Questions row that `a` answers: the last one clicked
let projectTab: ProjectTab = 'questions' // the open tab of the PROJECT block; not stored, a reload opens Questions

// The Waiting prompts (owner, 2026-11-29): a click asks Claude to explain the
// question; `a` adds the answer line. Each goes after what the box holds.
export const explainLine = (q: Question) => `Explain decision ${q.id} (${q.text}): the options, the trade-offs and your recommendation.`
/** The `e` key: every open question explained at once, numbered so that the person can answer by number. */
export const explainAllLine = (qs: readonly Question[]) => {
  const ids = qs.map(q => q.id).join(', ')
  const which = qs.length === 1 ? `the open question (${ids})` : `the ${qs.length} open questions (${ids})`
  return `Explain ${which} of the decisions store. For each, with a number: what it decides and why it is open, the options, the trade-offs, your recommendation, and what happens if I do not answer. End with one line that shows how I can answer all by number.`
}
/** The Todo key: a line that asks Claude to start an item of the handoff file. */
export const startLine = (text: string) => `Start this item: ${text}`
/** The Todo items: the handoff Next; its first item is the current one. */
export const todoOf = (b: Board): TodoItem[] => b.next.map((text, i) => ({ text, kind: i === 0 ? 'current' : 'next' }))
/** The Backlog items; a board stored without a backlog has none. */
export const backlogOf = (b: Board): TodoItem[] => (b.backlog ?? []).map(text => ({ text, kind: 'backlog' }))
export const answerLine = (q: Question) => `Answer to decision ${q.id} (${q.text}): `
/** `line` as it is added to a box that holds `box`: on a new line when the box has text. */
export const appended = (box: string, line: string) => (box.trim() === '' || box.endsWith('\n') ? line : `\n${line}`)
let startupPending = false
let startupTries = 3 // a failed open is tried again at a later drawing
let I: Icons = iconSet('nerd')

export async function openBoard($: Engine) {
  await refreshBoard($)
  if (sections.includes('health')) void refreshAndFollow($)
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
export async function laneStarted($: Engine, d: { type: string; goal: string; token: string; resumed?: string }) {
  await update($, laneState, list => startedLanes(list, { ...d, at: Date.now() }))
  // Keep the elapsed minutes moving while a lane runs.
  if (laneTimer === undefined) laneTimer = $.clock.every(15_000, () => $.ui.invalidate('ui.render'))
}

// The spawn answer gives the row its agent's id.
export async function laneNamed($: Engine, token: string, id: string) {
  await update($, laneState, list => namedLanes(list, token, id))
}

// Called from the module's agent.report hook, and for a spawn that started no agent.
export async function laneEnded($: Engine, d: { agentId?: string; token?: string; type: string; status: 'completed' | 'failed' | 'stopped' }) {
  const list = await update($, laneState, prev => endedLanes(prev, { ...d, at: Date.now() }))
  if (Array.isArray(list) && !list.some((l: Lane) => l.status === 'running')) {
    laneTimer?.cancel()
    laneTimer = undefined
  }
}

// ---- Drawing --------------------------------------------------------------------

const IDLE_REDRAW_MS = 30_000
let idleRedraw: { cancel: () => void } | undefined

// Each drawing asks for one more, so the ages and the tools chart also move in an idle session. A closed pane does not
// draw, so the chain ends by itself.
const redrawLater = ($: Engine) => {
  idleRedraw?.cancel()
  idleRedraw = $.clock.after(IDLE_REDRAW_MS, () => $.ui.invalidate('ui.render'))
}

export type Section = 'waiting' | 'health' | 'lanes' | 'session'
const DEFAULT_SECTIONS: Section[] = ['session', 'health', 'waiting']
let sections: Section[] = DEFAULT_SECTIONS

export const parseSections = (value: string): Section[] => {
  const known: Section[] = ['waiting', 'health', 'lanes', 'session']
  const picked = value
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter((s): s is Section => (known as string[]).includes(s))
  return picked.length > 0 ? [...new Set(picked)] : DEFAULT_SECTIONS
}

// The dock's layout, like split panes in an IDE: framed blocks when docked
// (not mini), in the order of the setting; Session keeps its content height; the other blocks
// share the rest 1:1 (the first takes the odd row); Health keeps its content height until graded.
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
const GROWING_MIN_ROWS = 8 // frame, header, rule, two rows, rule, footer

// The blocks of a short pane, in the order of the setting: a block that fits is drawn whole, when one line stays for each
// block after it; the others are one line with their name and state.
function wholeBlocks(order: Section[], room: number, rowsOf: (name: Section) => number): Section[] {
  let left = room
  return order.filter((name, i) => {
    const isWhole = rowsOf(name) + (order.length - i - 1) <= left
    left -= isWhole ? rowsOf(name) : 1
    return isWhole
  })
}

export function layoutOf(d: LayoutInput) {
  const isDock = d.placement === 'dock' && d.layout !== 'mini'
  const order = d.sections
  // The rows of a block that keeps its content height; null for one that grows. Session: frame, header + rule, rows[, next].
  const ownRows = (name: Section) =>
    name === 'session' ? 2 + 2 + 3 + (d.hasHandoff ? 1 : 0) : name === 'health' && !d.hasGrades ? UNGRADED_HEALTH_ROWS : null
  const body = d.bodyRows - HEADER_ROWS
  const whole = isDock ? wholeBlocks(order, body, name => ownRows(name) ?? GROWING_MIN_ROWS) : order
  const isCompact = (name: Section) => !whole.includes(name)
  const growing = whole.filter(name => ownRows(name) === null)
  const fixedRows = order.reduce((rows, name) => rows + (isCompact(name) ? 1 : (ownRows(name) ?? 0)), 0)
  const room = body - fixedRows
  const share = growing.length > 0 ? Math.floor(room / growing.length) : 0
  // Math.floor leaves room % n rows; the first growing block takes them, so no empty row stays at the bottom.
  const extra = growing.length > 0 && share * growing.length < room ? room - share * growing.length : 0
  const heightOf = (name: Section) => (isDock && growing.includes(name) ? share + (name === growing[0] ? extra : 0) : undefined)
  // The host's row count and a block's real height can differ by a row; the last block takes the slack.
  const growsOf = (name: Section) => isDock && name === growing.at(-1)
  const rowsUsed = HEADER_ROWS + fixedRows + growing.reduce((rows, name) => rows + (heightOf(name) ?? 0), 0)
  return { isDock, order, heightOf, growsOf, isCompact, rowsUsed }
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

  // After a Bash call: a new test record is drawn. The kit's hook writes it beside this call.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    $.clock.after(800, () => void refreshIfTested($))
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
    const root = grades.repos[0]?.path ?? ''
    const rootGrade = grades.byPath[root]
    const lastGate = rootGrade !== undefined && 'tests' in rootGrade ? (rootGrade.tests ?? null) : null
    const lanes = await read($, laneState)
    const width = Math.max(20, e.props.bodyColumns - 4)
    const qs = board.questions

    if (e.props.placement === 'widget') {
      return widgetLine(el, I, qs.length, lanes.filter(l => l.status === 'running').length, lastGate)
    }
    redrawLater($)
    const live = await liveAgents($)
    const now = Date.now()
    const look = sessionLook({ working: facts.working, needsYou: facts.needsYou, agents: live.length, oldest: oldestRunning(lanes, live), now })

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

    const hm = healthModel(grades)
    const lay = layoutOf({
      placement: e.props.placement,
      layout,
      sections,
      hasHandoff: board.handoffPath !== null,
      hasGrades: hm.hasGrades,
      bodyRows: e.props.scroll.bodyRows,
    })
    const specs: Record<Section, () => PanelSpec> = {
      waiting: () =>
        projectPanel(el, I, {
          questions: qs,
          todo: todoOf(board),
          backlog: backlogOf(board),
          tab: projectTab,
          width,
          height: lay.heightOf('waiting'),
          selected: selectedQuestion,
          onTab: tab => () => {
            projectTab = tab
            $.ui.invalidate('ui.render')
          },
          onExplain,
          onExplainAll: () => void $.prompt.submit({ text: explainAllLine(qs) }),
          onAnswer,
          onStart: text => () => void addLine(startLine(text)),
        }),
      lanes: () => lanesPanel(el, I, { lanes, now: Date.now(), width }),
      session: () =>
        sessionPanel(el, I, {
          board,
          lastGate,
          look,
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
          issues: board.queued ?? [],
          height: lay.isCompact('health') ? 1 : lay.heightOf('health'),
          onFixIssue: text => () => void addLine(fixIssueLine(text, board.handoffPath ?? 'HANDOFF.md')),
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

    const frameOf = (name: Section) => ({ framed: lay.isDock, focused: name === 'waiting' && e.props.isFocused, width, height: lay.heightOf(name), grows: lay.growsOf(name), compact: lay.isCompact(name) })

    const legendColour: Record<Section, string> = { waiting: AMBER, health: hm.colour, lanes: VIOLET, session: ACCENT }
    const legendName: Record<Section, string> = { waiting: 'project', health: 'code health', lanes: 'lanes', session: 'session' }
    const model = prettyModel(await $.session.model().catch(() => '')).toUpperCase() || 'CLAUDE'
    const header = topHeader(el, {
      model,
      look,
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

const boardIsOpen = async ($: Engine) => (await $.ui.panes()).some(p => p.id === PANE)

// After a main turn, and at a start: refresh only while the board is open.
export async function refreshBoardIfOpen($: Engine) {
  try {
    if (await boardIsOpen($)) {
      await refreshBoard($)
      // The kit answers with its last grade, without a scan, so this is cheap.
      if (sections.includes('health')) void refreshAndFollow($)
    }
  } catch {
    // The next open refreshes it.
  }
}
