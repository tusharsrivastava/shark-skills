import type { EngineInterface, PluginOptions, Register, ThemeSetArgs } from 'claude-code'

import { makeColors } from './make-colors.js'
import { ACCENT, AMBER, CORAL, MUTED, STEEL, TRACK } from './palette'
import { facts, prettyModel } from './facts'
import { registerSettings, startSettings } from './settings-pane'
import { registerDiagrams } from './diagrams/register'
import { registerReader, startReader } from './reader/register'
import { laneEnded, laneStarted, parseSections, refreshBoardIfOpen, registerBoard, startBoard } from './board-pane'

// shark-overdrive: the Claude Code layer over the portable shark kit.
// This module: the desktop theme, the status line (mode, context, model, cost),
// spinner and turn-end words, working-rule tips, the operator start, and the
// agent counts. The side panel is board-pane.tsx; the settings pane is
// settings-pane.tsx.

const { theme, problems } = makeColors({
  label: 'Shark deep water',
  roles: { accent: ACCENT, danger: CORAL, success: '#4f9a6a', warning: AMBER, pro: '#7a6bc4' },
  light: {
    gray: {
      anchors: {
        'surface-0': '#e6ebec',
        'surface-1': '#edf1f1',
        'surface-2': '#f4f7f7',
        'text-primary': '#0b2832',
        'text-secondary': '#2e4a52',
        'text-muted': '#4f656b',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#0b1c22',
        'surface-1': '#10242b',
        'surface-2': '#152c34',
        'surface-3': '#1a333c',
        'text-primary': '#dce5e1',
        'text-secondary': '#c5d0cb',
        'text-muted': '#a1aaa6',
      },
    },
  },
})

const LOOK: ThemeSetArgs = { colors: theme }

// Terminal colour by SGR truecolour; StatusLine text may hold SGR styles.
const sgr = (hex: string) =>
  `\x1b[38;2;${parseInt(hex.slice(1, 3), 16)};${parseInt(hex.slice(3, 5), 16)};${parseInt(hex.slice(5, 7), 16)}m`
const RESET = '\x1b[0m'

// Session facts the status line shows. Module state: a reload starts it again,
// and the next turn refills it.
let contextPercent: number | undefined

const modeText = () => {
  if (!facts.operatorOn) return `${sgr(MUTED)}operator off${RESET}`
  if (facts.sharkAgents > 0) return `${sgr(AMBER)}mode:orchestrated · ${facts.sharkAgents} lane${facts.sharkAgents === 1 ? '' : 's'}${RESET}`
  return `${sgr(STEEL)}mode:direct${RESET}`
}

const contextBar = () => {
  const label = `${sgr(MUTED)}ctx${RESET}`
  if (contextPercent === undefined) return `${label} ${sgr(TRACK)}${'─'.repeat(10)}${RESET}`
  // At least one cell once anything is used, so 3 % does not look empty.
  const filled = Math.min(10, Math.max(contextPercent > 0 ? 1 : 0, Math.round(contextPercent / 10)))
  const colour = contextPercent >= 80 ? CORAL : contextPercent >= 50 ? AMBER : ACCENT
  return `${label} ${sgr(colour)}${'━'.repeat(filled)}${sgr(TRACK)}${'─'.repeat(10 - filled)}${RESET} ${sgr(colour)}${contextPercent}%${RESET}`
}

// The spinner verb moves on every few seconds while a turn runs.
const VERB_MS = 4000
let verbStep = 0
let verbTimer: { cancel: () => void } | undefined

// Model and cost, as the status line draws them.
let modelName: string | undefined
let costUsd: number | undefined

const modelText = () => (modelName === undefined ? '' : `  ${sgr(STEEL)}${prettyModel(modelName)}${RESET}`)
const costText = () => (costUsd === undefined ? '' : `  ${sgr(MUTED)}$${costUsd.toFixed(2)}${RESET}`)

const markText = () =>
  `${sgr(ACCENT)}▲ shark${RESET}  ${modeText()}  ${contextBar()}${modelText()}${costText()}`

const isShark = (name: string) => name.startsWith('shark:')

// The operator start. The portable kit asks the model to run the harness
// first (AGENTS.md `## Session harness`); the mod makes it a system prompt
// section, and reads the transcript to know whether it already ran.
const OPERATOR = 'shark:operator'
let harnessIsShark = false // the project's `## Session harness` names /shark:operator

const START_SECTION = [
  'shark-overdrive: this project names `/shark:operator` as its session harness (`## Session harness`).',
  'If you are the main session and the operator has not run yet, invoke the Skill tool with skill',
  '`shark:operator` before your first answer, one time. A subagent ignores this line.',
].join('\n')

type Engine = EngineInterface

const readHarness = async ($: Engine) => {
  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    try {
      if (!(await $.fs.exists(file))) continue
      const text = await $.fs.read(file)
      const section = /^## Session harness\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)
      if (section !== null) return (section[1] ?? '').includes('/shark:operator')
    } catch {
      // An unreadable file counts as no harness.
    }
  }
  return false
}

// True once the transcript holds a Skill call that loaded the operator.
const operatorInTranscript = async ($: Engine) => {
  try {
    const messages = await $.session.messages()
    return messages.some(m =>
      m.toolUses.some(u => u.tool === 'Skill' && u.input.skill === OPERATOR) ||
      (m.role === 'user' && m.text.includes(`<command-name>/${OPERATOR}</command-name>`)),
    )
  } catch {
    return false
  }
}

// Spinner verbs. One verb per engine word, so a turn keeps one verb.
const VERBS = ['Circling', 'Tracking', 'Cruising', 'Diving', 'Sounding', 'Surfacing', 'Schooling', 'Sweeping']
// The line that closes a turn ("Baked for 3s") takes the past tense.
const PAST = ['Circled', 'Tracked', 'Cruised', 'Dove', 'Sounded', 'Surfaced', 'Schooled', 'Swept']
const hashOf = (word: string) => {
  let hash = 0
  for (const ch of word) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return hash
}
const verbFor = (word: string) => VERBS[(hashOf(word) + verbStep) % VERBS.length] ?? word
const pastFor = (word: string) => PAST[hashOf(word) % PAST.length] ?? word

// Tips: the shark working rules, one line each.
const TIPS = [
  'shark: never git stash. A stash in a shared tree takes the work of another agent.',
  'shark: never --no-verify. The hooks are the gate.',
  'shark: one reason for each commit. A refactor never shares a commit with a behaviour change.',
  'shark: run the scoped gate for each change; the full gate one time, last.',
  'shark: a known defect gets a failing regression test first, then the fix.',
  'shark: measure a baseline before you add complexity.',
  'shark: a report names the gate that ran and each file not committed.',
  'shark: ask the design question before the build, with one recommendation.',
]
let tipIndex = 0

// The user's settings (plugin.json `userConfig`; settings.json `pluginConfigs`).
// A change reloads the module, so each hook is registered only when it is on.
type StatusLineMode = 'shark' | 'shark+command' | 'command'
const config = (options: PluginOptions) => {
  const bool = (key: string, fallback: boolean) => (typeof options[key] === 'boolean' ? (options[key] as boolean) : fallback)
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const value = options[key]
    return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
  }
  return {
    statusLine: pick<StatusLineMode>('statusLine', ['shark', 'shark+command', 'command'], 'shark'),
    operatorStart: bool('operatorStart', true),
    spinnerVerbs: bool('spinnerVerbs', true),
    tips: bool('tips', true),
    theme: pick('theme', ['deep-water', 'off'] as const, 'deep-water'),
    panesOnStartup: bool('panesOnStartup', false),
    dockSections: typeof options.dockSections === 'string' ? options.dockSections : 'health,waiting,session',
    icons: pick('icons', ['nerd', 'plain'] as const, 'nerd'),
    renderDiagrams: bool('renderDiagrams', true),
    reader: pick('reader', ['auto', 'typeset', 'text'] as const, 'auto'),
    readerShowFiles: bool('readerShowFiles', true),
    layout: pick('layout', ['auto', 'compact', 'wide', 'mini'] as const, 'auto'),
  }
}

export const register: Register = (on, options) => {
  const cfg = config(options)
  registerSettings(on, options)
  if (cfg.renderDiagrams) registerDiagrams(on, cfg.icons)
  registerReader(on, cfg.icons, cfg.reader, cfg.readerShowFiles)
  registerBoard(on, cfg.layout, cfg.panesOnStartup, parseSections(cfg.dockSections), cfg.icons)

  on('session.start', async ($, e, next) => {
    try {
      if (cfg.theme === 'deep-water') {
        const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
        if (unpainted !== undefined) {
          $.ui.toast(`shark-overdrive: ${unpainted}`)
        }
        await $.theme.set(LOOK)
      } else {
        // The user set the theme off in the settings: that is the ask to clear it.
        await $.theme.clear()
      }
    } catch (error) {
      $.ui.log(`shark-overdrive: theme not set: ${String(error)}`)
    }
    await startSettings($)
    await startBoard($)
    await startReader($, cfg.readerShowFiles)
    // A reload or a resume reads the facts again.
    harnessIsShark = await readHarness($)
    facts.operatorOn = await operatorInTranscript($)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // Until the operator runs, ask the model to start it before its first answer.
  if (cfg.operatorStart) on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!harnessIsShark || facts.operatorOn) return composed
    return {
      ...composed,
      sections: [...composed.sections, { id: 'shark-overdrive:operator-start', text: START_SECTION, scope: 'session' }],
    }
  })

  // The status line reads the live context fill each time it draws.
  if (cfg.statusLine !== 'command') on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    try {
      const { context, cost } = await $.session.usage()
      if (context.percent !== undefined) contextPercent = context.percent
      if (cost !== undefined) costUsd = cost.usd
      modelName = await $.session.model()
    } catch {
      // Keep the last values; a part not read yet is left out of the line.
    }
    // `shark`: the shark line only. `shark+command`: the command's output after it.
    const mark = markText()
    const text = cfg.statusLine === 'shark+command' && e.props.text !== null ? `${mark}  ${e.props.text}` : mark
    return next({ ...e, props: { ...e.props, text } })
  })

  // While the main turn runs: move the spinner verb on and redraw the status
  // line, so both stay live. Stop when the turn ends.
  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      facts.working = true
      $.ui.invalidate('ui.render')
    }
    if (cfg.spinnerVerbs && e.agentId === undefined) {
      verbTimer?.cancel()
      verbTimer = $.clock.every(VERB_MS, () => {
        verbStep += 1
        $.ui.invalidate('ui.render')
      })
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      facts.working = false
      verbTimer?.cancel()
      verbTimer = undefined
      await refreshBoardIfOpen($)
    }
    $.ui.invalidate('ui.render')
    return done
  })

  // Operator mode: on once shark:operator loads.
  on('skill.prompt', ($, e, next) => {
    if (e.skill === 'shark:operator' || (e.pluginName === 'shark' && e.skill.endsWith('operator'))) {
      facts.operatorOn = true
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  // Agents: every one goes to the side panel; shark:* ones also set the mode.
  on('agent.spawn', async ($, e, next) => {
    // The side panel shows every agent; the status line's mode counts shark ones.
    await laneStarted($, e.subagentType, e.description)
    if (isShark(e.subagentType)) {
      facts.sharkAgents += 1
      $.ui.invalidate('ui.render')
    }
    return next(e)
  }).catch(($, e, next) => next(e)) // an observer: a failure here never blocks the agent

  on('agent.report', async ($, e, next) => {
    await laneEnded($, e.subagentType, e.status)
    if (isShark(e.subagentType)) {
      facts.sharkAgents = Math.max(0, facts.sharkAgents - 1)
      $.ui.invalidate('ui.render')
    }
    return next(e)
  }).catch(($, e, next) => next(e)) // an observer: a failure here never loses the report

  if (cfg.spinnerVerbs) on('ui.render', { component: 'Spinner' }, ($, e, next) =>
    next({ ...e, props: { ...e.props, word: verbFor(e.props.word) } }),
  )

  if (cfg.spinnerVerbs) on('ui.render', { component: 'TurnDuration' }, ($, e, next) =>
    next({ ...e, props: { ...e.props, word: pastFor(e.props.word) } }),
  )

  on('ui.render', { component: 'PromptHint' }, ($, e, next) =>
    next({ ...e, props: { ...e.props, tail: '▲ shark' } }),
  )

  if (cfg.tips) on('ui.tip', () => {
    const at = tipIndex % TIPS.length
    tipIndex += 1
    return { id: `shark-rule-${at}`, text: TIPS[at] ?? TIPS[0]! }
  })
}
