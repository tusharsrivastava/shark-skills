import { switchScope, nextTab, overviewTab } from './health'
import { openBoard, refreshBoardIfOpen } from './open'
import { layoutNow, sectionsNow, setBoardOptions } from './options'
import { countCall, refreshBoard, refreshIfTested, rescanHealth } from './refresh'
import { facts, modeWord } from '../session-facts'
import { liveAgents } from '../../kit/agents'
import { gitFacts } from '../../kit/git'
import { answerLine, appended, backlogOf, explainAllLine, explainLine, layoutOf, startLine, todoOf, touchesStore, type Layout } from '../../model/board'
import { prettyModel } from '../../model/format'
import { oldestRunning, sessionLook } from '../../model/session'
import { iconSet, type Icons } from '../../ui/icons'
import { ACCENT, AMBER, MUTED, STEEL, VIOLET } from '../../ui/palette'
import { panel, type El, type PanelSpec } from '../../ui/panel'
import { fixIssueLine, healthModel, healthPanel } from '../../views/board/health'
import { lanesPanel } from '../../views/board/lanes'
import { projectPanel, type ProjectTab } from '../../views/board/project'
import { sessionPanel, sonarRow } from '../../views/board/session'
import { topHeader, widgetLine } from '../../views/board/top'
import type { CommandRunInput, EngineInterface, On } from 'claude-code'
import type { Question } from '../../../types'
import { readActivity, readBoard, readGrades, readHealth, readLanes } from './state'
// The side panel (`/shark-pane`): stacked blocks, like split panes in an IDE.
// Waiting for you (questions of the latest reply and the handoff file), Lanes
// (optional: the agents that run), and the Session footer (sonar chart of tool
// calls, last gate, changed files). A view only: every row comes from the
// transcript, the handoff file, agent and tool events, or git.

type Engine = EngineInterface


// ---- Open and the command -----------------------------------------------------

let selectedQuestion = 0 // the Questions row that `a` answers: the last one clicked
let projectTab: ProjectTab = 'questions' // the open tab of the PROJECT block; not stored, a reload opens Questions

let startupPending = false
let startupTries = 3 // a failed open is tried again at a later drawing
let I: Icons = iconSet('nerd')


async function openAtStartup($: Engine) {
  try {
    await openBoard($)
  } catch (error) {
    startupPending = true
    $.ui.log(`shark-overdrive: board not opened at start: ${String(error)}`)
  }
}


const PANE = 'shark-board'
const PANE_COMMAND = 'shark-pane'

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


// ---- Drawing --------------------------------------------------------------------

const IDLE_REDRAW_MS = 30_000
let idleRedraw: { cancel: () => void } | undefined

// Each drawing asks for one more, so the ages and the tools chart also move in an idle session. A closed pane does not
// draw, so the chain ends by itself.
const redrawLater = ($: Engine) => {
  idleRedraw?.cancel()
  idleRedraw = $.clock.after(IDLE_REDRAW_MS, () => $.ui.invalidate('ui.render'))
}


const modeColour = () => (!facts.operatorOn ? MUTED : facts.sharkAgents > 0 ? AMBER : STEEL)

export const registerBoard = (on: On, chosen: Layout, openAtStart: boolean, order: Section[], icons: string) => {
  I = iconSet(icons)
  startupPending = openAtStart
  setBoardOptions(chosen, order)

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
    const board = await readBoard($)
    const activity = await readActivity($)
    const health = await readHealth($)
    const grades = await readGrades($)
    const root = grades.repos[0]?.path ?? ''
    const rootGrade = grades.byPath[root]
    const lastGate = rootGrade !== undefined && 'tests' in rootGrade ? (rootGrade.tests ?? null) : null
    const lanes = await readLanes($)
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
      layout: layoutNow(),
      sections: sectionsNow(),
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

