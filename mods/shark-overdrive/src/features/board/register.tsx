import { switchScope, nextTab, openTab, overviewTab } from './health'
import { openBoard, refreshBoardIfOpen, resumeOnDraw } from './open'
import { layoutNow, sectionsNow, setBoardOptions } from './options'
import { countCall, refreshBoard, refreshIfTested, rescanHealth } from './refresh'
import { away, currentState, facts, modeWord } from '../session-facts'
import { liveAgents } from '../../kit/agents'
import { playerArtPixels, playerPlay, playerSend } from '../../kit/player'
import { PRESENCE_COMMAND } from '../../kit/presence'
import type { PresenceInput } from '../../model/presence'
import { parsePreview, previewInput } from '../../model/presence-preview'
import { gitFacts } from '../../kit/git'
import { answerLine, appended, backlogOf, explainAllLine, explainLine, layoutOf, shipLine, startLine, todoOf, touchesStore, type Layout, type Section, type TodoItem } from '../../model/board'
import { runTasks } from '../../kit/tasks'
import { prettyModel } from '../../model/format'
import { artDraw, keyAction, musicRows, musicView, type ArtDraw, type MusicKey, type MusicViewSetting } from '../../model/music'
import { picturesAllowed, type ReaderMode } from '../../model/pictures'
import { isKitUnsupported } from '../../model/health'
import { oldestRunning, sessionLook } from '../../model/session'
import { iconSet, type Icons } from '../../ui/icons'
import { ACCENT, AMBER, MUTED, STEEL, VIOLET } from '../../ui/palette'
import { panel, type El, type PanelSpec } from '../../ui/panel'
import { fixIssueLine, healthModel, healthPanel } from '../../views/board/health'
import { lanesPanel } from '../../views/board/lanes'
import { projectPanel, todoKey, type ProjectTab } from '../../views/board/project'
import { sessionPanel, shipText, sonarRow } from '../../views/board/session'
import { topHeader, widgetLine } from '../../views/board/top'
import type { CommandRunInput, EngineInterface as Engine, On, RenderInput } from 'claude-code'
import type { Question } from '../../../types'
import { readActivity, readBoard, readGrades, readHealth, readLanes } from './state'

/**
 * The side panel (`/shark-pane`): stacked blocks for the project, the lanes, the code health and the session.
 * The pane only shows what the transcript, the handoff file, the agent and tool events, and git give.
 */

type PaneInput = RenderInput<'Pane'>
type PaneState = Awaited<ReturnType<typeof readPaneState>>
type PaneData = PaneState & { look: ReturnType<typeof sessionLook>; model: string; art: ArtDraw | null }

const PANE = 'shark-board'
const PANE_COMMAND = 'shark-pane'
const IDLE_REDRAW_MS = 30_000
const STARTUP_TRIES = 3
const TEST_RECORD_WAIT_MS = 800

let selectedQuestion = 0
let selectedTodo: string | null = null
let todoTimer: { cancel(): void } | null = null
const SELECTION_MS = 3_000
let projectTab: ProjectTab = 'questions'
let startupPending = false
let startupTries = STARTUP_TRIES
let I: Icons = iconSet('nerd')
let readerMode: ReaderMode = 'auto'
let musicSetting: MusicViewSetting = 'full'
let artPixels: { path: string; pixels: Uint8Array | null } | undefined
let idleRedraw: { cancel: () => void } | undefined

/**
 * Opens the board at the start of a session. The caller runs it after the first drawing, because the engine refuses
 * a state write during a drawing. The caller runs it only in the fullscreen layout, where the pane is a sidebar.
 */
async function openAtStartup($: Engine) {
  try {
    await openBoard($)
  } catch (error) {
    startupPending = true
    $.ui.log(`shark-overdrive: board not opened at start: ${String(error)}`)
  }
}

/** Registers the `/shark-pane` and `/shark-preview` commands. */
export async function startBoard($: Engine) {
  try {
    await $.command.register({
      name: PANE_COMMAND,
      description: 'Open a shark pane: board (default), or close',
      argumentHint: '[board|close]',
    })
    await $.command.register({ name: PREVIEW_COMMAND, description: 'Show a sample case of a board row with dummy data; changes no real state', argumentHint: 'presence <1-9|off>' })
  } catch (error) {
    $.ui.log(`shark-overdrive: /${PANE_COMMAND} not registered: ${String(error)}`)
  }
}

const PREVIEW_COMMAND = 'shark-preview'

/** Answers `/shark-preview presence <1-9|off>`: draws a sample case in the presence row, or the live data again. */
async function answerPreview($: Engine, e: CommandRunInput) {
  const asked = parsePreview(e.args)
  if ('error' in asked) return { text: `Usage: /${PREVIEW_COMMAND} presence <1-9|off>` }
  facts.presencePreview = asked.case
  await refreshBoardIfOpen($)
  return { text: asked.case === null ? 'presence row: live data again.' : `presence row: preview case ${asked.case}. /${PREVIEW_COMMAND} presence off goes back to live data.` }
}

const answerPane = async ($: Engine, e: CommandRunInput) => {
  const arg = e.args.trim().toLowerCase()
  if (arg === 'close') {
    await $.ui.close({ id: PANE })
    return { text: 'board closed.' }
  }
  if (arg !== '' && arg !== 'board') {
    return { text: `Usage: /${PANE_COMMAND} [board|close]. Lanes, health, merge and debug come later.` }
  }
  await openBoard($)
  return { text: 'board open. ctrl+x tab gives it the keys: 1-9 explain a question, e explain all, a answer one, r refresh.' }
}

const redrawLater = ($: Engine) => {
  idleRedraw?.cancel()
  idleRedraw = $.clock.after(IDLE_REDRAW_MS, () => $.ui.invalidate('ui.render'))
}

const modeColour = () => (!facts.operatorOn ? MUTED : facts.sharkAgents > 0 ? AMBER : STEEL)

async function readPaneState($: Engine, e: PaneInput) {
  const board = await readBoard($)
  const activity = await readActivity($)
  const health = await readHealth($)
  const grades = await readGrades($)
  const root = grades.repos[0]?.path ?? ''
  const rootGrade = grades.byPath[root]
  const lastGate = rootGrade !== undefined && 'tests' in rootGrade ? (rootGrade.tests ?? null) : null
  const lanes = await readLanes($)
  const width = Math.max(20, e.props.bodyColumns - 4)
  return { board, activity, health, grades, lanes, lastGate, width }
}

async function readPaneData($: Engine, state: PaneState): Promise<PaneData> {
  const live = await liveAgents($)
  const look = sessionLook({ working: facts.working, needsYou: facts.needsYou, agents: live.length, oldest: oldestRunning(state.lanes, live), now: Date.now() })
  const model = prettyModel(await $.session.model().catch(() => '')).toUpperCase() || 'CLAUDE'
  return { ...state, look, model, art: await musicArt($) }
}

/** Chooses how the album art is drawn, and reads its pixels for the quadrants and for the mood. The last file read stays in memory. */
async function musicArt($: Engine): Promise<ArtDraw | null> {
  if (facts.music === null) return null
  const art = musicView(facts.music.answer, facts.music.frame).art
  if (art === null) return null
  const pictures = picturesAllowed(readerMode, (await $.env.get('TERM_PROGRAM')) ?? '', (await $.env.get('TERM')) ?? '')
  if (artPixels?.path !== art.rgba || artPixels.pixels === null) artPixels = { path: art.rgba, pixels: await playerArtPixels($, art.rgba) }
  return artDraw(art, pictures, artPixels.pixels)
}

/** Does what a music key does for the last answer, then keeps the new answer and draws it. */
async function pressMusic($: Engine, key: MusicKey) {
  const music = facts.music
  if (music === null) return
  const action = keyAction(music.answer, key)
  if (action.kind === 'none') return
  music.answer = action.kind === 'send' ? await playerSend($, action.words) : await playerPlay($, music)
  $.ui.invalidate('ui.render')
}

/** Runs tasks.mjs steps in order until one fails; refreshes the board when all ran, else logs the failure. */
async function writeTasks($: Engine, id: string, steps: string[][]): Promise<boolean> {
  for (const args of steps) {
    const ran = await runTasks($, args).catch(error => ({ ok: false, text: String(error) }))
    if (!ran.ok) {
      $.ui.log(`shark-overdrive: ${args[0]} ${id} failed: ${ran.text}`, { to: 'debug' })
      return false
    }
  }
  void refreshBoardIfOpen($)
  return true
}

/**
 * The press of a row (D-20261217-a477). A Backlog item with an id moves to Todo. The first press on a Todo item selects
 * it for 3 s and fills nothing, so the board keeps the focus for `k`; a press on the selected item starts it. Starting marks an
 * item with an id started in the task store, then fills the start line.
 */
async function pressItem($: Engine, item: TodoItem) {
  if (item.kind === 'backlog' && item.id !== undefined) {
    await writeTasks($, item.id, [['move', item.id, '--list', 'next']])
    return
  }
  if (item.kind !== 'backlog' && selectedTodo !== todoKey(item)) {
    selectTodo($, todoKey(item))
    return
  }
  selectTodo($, null)
  if (item.id !== undefined) await writeTasks($, item.id, [['start', item.id]])
  await addLine($, startLine(item))
}

/** Sets the selected Todo item and redraws; a selection ends after SELECTION_MS. */
function selectTodo($: Engine, key: string | null) {
  todoTimer?.cancel()
  todoTimer = null
  selectedTodo = key
  $.ui.invalidate('ui.render')
  if (key !== null) todoTimer = $.clock.after(SELECTION_MS, () => selectTodo($, null))
}

/** The `k` key: the selected Todo item goes back to the Backlog; a started item is stopped first. */
async function toBacklog($: Engine, todo: TodoItem[]) {
  const item = todo.find(t => t.id !== undefined && todoKey(t) === selectedTodo)
  if (item?.id === undefined) return
  const stop = item.kind === 'current' ? [['stop', item.id, '--reason', 'moved to the Backlog from the board']] : []
  if (await writeTasks($, item.id, [...stop, ['move', item.id, '--list', 'backlog']])) selectTodo($, null)
}

async function addLine($: Engine, line: string) {
  let box = ''
  try {
    box = (await $.prompt.read()).text
  } catch {
    box = ''
  }
  await $.prompt.fill({ text: appended(box, line), mode: 'append' })
}

/** Writes the command for the next presence state into the prompt box with the `p` key: from here `away`, else `off`. It changes nothing itself. */
async function togglePresence($: Engine) {
  await addLine($, `/${PRESENCE_COMMAND} ${currentState() === 'here' ? 'away' : 'off'}`)
}

/** Gives the input of the presence row: the preview case when one is set, else the live state. */
function presenceInput(): PresenceInput {
  const now = Date.now()
  const preview = facts.presencePreview === null ? null : previewInput(facts.presencePreview, now)
  if (preview !== null) return preview
  const state = currentState()
  const counts = state === 'standby' ? away.tally : (facts.presence.away?.counts ?? null)
  return { state, since: facts.presence.away?.since, counts, threads: facts.presence.threads, now }
}

function drawPane($: Engine, e: PaneInput, data: PaneData) {
  const el: El = $.ui.resolve(e)
  const { board, activity, health, grades, lanes, lastGate, width, look, model, art } = data
  const qs = board.questions
  const onExplain = (i: number, q: Question) => async () => {
    selectedQuestion = i
    $.ui.invalidate('ui.render')
    await addLine($, explainLine(q))
  }
  const onAnswer = async () => {
    const i = selectedQuestion < qs.length ? selectedQuestion : 0
    const q = qs[i]
    if (q !== undefined) await addLine($, answerLine(q))
  }

  const hm = healthModel(grades)
  const music = facts.music === null ? null : musicView(facts.music.answer, facts.music.frame)
  const lay = layoutOf({
    placement: e.props.placement,
    layout: layoutNow(),
    sections: sectionsNow(),
    hasHandoff: board.handoffPath !== null,
    hasGrades: hm.hasGrades,
    bodyRows: e.props.scroll.bodyRows - (music === null ? 0 : 1 + musicRows(music, art, musicSetting)),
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
        selectedTodo,
        onTab: tab => () => {
          projectTab = tab
          $.ui.invalidate('ui.render')
        },
        onExplain,
        onExplainAll: () => void $.prompt.submit({ text: explainAllLine(qs) }),
        onAnswer,
        onStart: item => () => void pressItem($, item),
        onToBacklog: () => void toBacklog($, todoOf(board)),
      }),
    lanes: () => lanesPanel(el, I, { lanes, now: Date.now(), width }),
    session: () =>
      sessionPanel(el, I, {
        board,
        lastGate,
        look,
        width,
        presence: presenceInput(),
        onTogglePresence: () => void togglePresence($),
        sonar: sonarRow(el, I, { activity, width, isRaster: e.surface === 'terminal' }),
        refresh: <el.Button key="refresh" hotkey="r" plain dimColor label="refresh" onPress={() => void refreshBoard($)} />,
        onShip: () => {
          if (board.ship) void addLine($, shipLine(board.ship, shipText(board.ship).text))
        },
        music: music === null ? undefined : { view: music, art, width, setting: musicSetting, onKey: key => () => void pressMusic($, key) },
      }),
    health: () =>
      healthPanel(el, I, {
        model: hm,
        grades,
        health,
        width,
        issues: board.queued ?? [],
        height: lay.isCompact('health') ? 1 : lay.heightOf('health'),
        onFixIssue: text => () => void addLine($, fixIssueLine(text, board.handoffPath ?? 'HANDOFF.md')),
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
        onOpenTab: id => () => void openTab($, id),
        onOverview: () => void overviewTab($),
      }),
  }

  const frameOf = (name: Section) => ({ framed: lay.isDock, focused: name === 'waiting' && e.props.isFocused, width, height: lay.heightOf(name), grows: lay.growsOf(name), compact: lay.isCompact(name) })

  const legendColour: Record<Section, string> = { waiting: AMBER, health: hm.colour, lanes: VIOLET, session: ACCENT }
  const legendName: Record<Section, string> = { waiting: 'project', health: 'code health', lanes: 'lanes', session: 'session' }
  const header = topHeader(el, {
    model,
    look,
    mode: modeWord().toUpperCase(),
    modeColour: modeColour(),
    legend: lay.order.map(name => ({ name: legendName[name], colour: legendColour[name] })),
    focused: e.props.isFocused,
    columns: e.props.bodyColumns,
    kitUnsupported: board.kitUnsupported === true || isKitUnsupported(health),
  })

  return (
    <el.Box flexDirection="column" height={lay.isDock ? e.props.scroll.bodyRows : undefined}>
      {header}
      {lay.order.map(name => panel(el, specs[name](), frameOf(name)))}
    </el.Box>
  )
}

/** Hooks the pane drawing, the `/shark-pane` command and the tool-call observers of the board. */
export type BoardOptions = { layout: Layout; openAtStart: boolean; order: Section[]; icons: string; reader: ReaderMode; musicView: MusicViewSetting }

export const registerBoard = (on: On, { layout, openAtStart, order, icons, reader, musicView }: BoardOptions) => {
  I = iconSet(icons)
  readerMode = reader
  musicSetting = musicView
  startupPending = openAtStart
  facts.isGradeFollowChecked = false
  setBoardOptions(layout, order)

  if (openAtStart) {
    on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
      if (startupPending && startupTries > 0 && e.viewport?.isFullscreen === true) {
        startupPending = false
        startupTries -= 1
        $.clock.after(0, () => void openAtStartup($))
      }
      return next(e)
    })
  }

  on('command.run', { command: PREVIEW_COMMAND }, answerPreview).catch(() => ({ text: `/${PREVIEW_COMMAND} failed; see the debug log.` }))
  on('command.run', { command: PANE_COMMAND }, answerPane).catch(($, e, next) =>
    next.called ? next(e) : { text: `/${PANE_COMMAND} failed; see the debug log.` },
  )
  on('tool.call', async ($, e, next) => {
    try {
      await countCall($)
    } catch {
      return next(e)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (touchesStore(e.command)) void refreshBoardIfOpen($)
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    $.clock.after(TEST_RECORD_WAIT_MS, () => void refreshIfTested($))
    return ran
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const state = await readPaneState($, e)
    resumeOnDraw($, state.lanes, state.grades)
    if (e.props.placement === 'widget') {
      const el: El = $.ui.resolve(e)
      return widgetLine(el, I, state.board.questions.length, state.lanes.filter(l => l.status === 'running').length, state.lastGate)
    }
    redrawLater($)
    return drawPane($, e, await readPaneData($, state))
  })
}
