import { refreshBoardIfOpen } from '../board/open'
import { facts } from '../session-facts'
import { operatorMarked } from './operator'
import { prettyModel } from '../../model/format'
import { TIPS, pastFor, verbFor } from '../../model/words'
import { RESET, sgr } from '../../ui/ansi'
import { ACCENT, AMBER, CORAL, MUTED, STEEL, TRACK } from '../../ui/palette'
import type { On } from 'claude-code'
export type StatusLineMode = 'shark' | 'shark+command' | 'command'
export type StatusOptions = { statusLine: StatusLineMode; spinnerVerbs: boolean; tips: boolean }

// Session facts the status line shows. Module state: a reload starts it again,
// and the next turn refills it.
let contextPercent: number | undefined
const COMPACT_REDRAW_MS = 500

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

let tipIndex = 0

export const registerStatus = (on: On, cfg: StatusOptions) => {
  // The status line reads the live context fill each time it draws.
  if (cfg.statusLine !== 'command') on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    try {
      const { context, cost } = await $.session.usage()
      // Absent from a compaction or /clear until the next response: the old fill is not true any more.
      contextPercent = context.percent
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

  // A compaction runs between turns: draw again once the engine has replaced the conversation.
  on('session.compact', async ($, e, next) => {
    const done = await next(e)
    $.clock.after(COMPACT_REDRAW_MS, () => $.ui.invalidate('ui.render'))
    return done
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
      // A compaction starts the kit hook again: the marker then holds this session.
      if (!facts.operatorOn) facts.operatorOn = await operatorMarked($)
      facts.working = false
      verbTimer?.cancel()
      verbTimer = undefined
      await refreshBoardIfOpen($)
    }
    $.ui.invalidate('ui.render')
    return done
  })

  // The engine's own view: a prompt that waits for the person, and each change of what runs.
  on('session.state', ($, e, next) => {
    facts.needsYou = e.status === 'waiting' ? (e.waitingFor ?? 'input needed') : null
    $.ui.invalidate('ui.render')
    return next(e)
  }).catch(($, e, next) => next(e))

  // Operator mode: on once shark:operator loads.
  on('skill.prompt', async ($, e, next) => {
    if (e.skill === 'shark:operator' || (e.pluginName === 'shark' && e.skill.endsWith('operator'))) {
      facts.operatorOn = true
      facts.manualOperator = await $.session.id()
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  if (cfg.spinnerVerbs) on('ui.render', { component: 'Spinner' }, ($, e, next) =>
    next({ ...e, props: { ...e.props, word: verbFor(e.props.word, verbStep) } }),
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
