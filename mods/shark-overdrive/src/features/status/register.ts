import { refreshBoardIfOpen } from '../board/open'
import { away, facts } from '../session-facts'
import { slackLink } from '../../kit/slack'
import { operatorMarked } from './operator'
import { prettyModel } from '../../model/format'
import { loadTipHistory, readTips, saveTipHistory } from '../../kit/tips'
import { EMPTY_HISTORY, nextSession, pickTip, type TipEntry, type TipHistory } from '../../kit/tip-pick'
import { pastFor, verbFor } from '../../model/words'
import { RESET, sgr } from '../../ui/ansi'
import { ACCENT, AMBER, CORAL, MUTED, STEEL, TRACK } from '../../ui/palette'
import type { EngineInterface, On } from 'claude-code'
export type StatusLineMode = 'shark' | 'shark+command' | 'command'
type StatusOptions = { statusLine: StatusLineMode; spinnerVerbs: boolean; tips: boolean }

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
  const minCellsOnceUsed = contextPercent > 0 ? 1 : 0
  const filled = Math.min(10, Math.max(minCellsOnceUsed, Math.round(contextPercent / 10)))
  const colour = contextPercent >= 80 ? CORAL : contextPercent >= 50 ? AMBER : ACCENT
  return `${label} ${sgr(colour)}${'━'.repeat(filled)}${sgr(TRACK)}${'─'.repeat(10 - filled)}${RESET} ${sgr(colour)}${contextPercent}%${RESET}`
}

const VERB_MS = 4000
let verbStep = 0
let verbTimer: { cancel: () => void } | undefined

let modelName: string | undefined
let costUsd: number | undefined

const modelText = () => (modelName === undefined ? '' : `  ${sgr(STEEL)}${prettyModel(modelName)}${RESET}`)
const costText = () => (costUsd === undefined ? '' : `  ${sgr(MUTED)}$${costUsd.toFixed(2)}${RESET}`)

type SlackState = typeof slackLink.state

/**
 * Gives the presence badge of the status line. The Slack word shows only while the session is standby or away.
 *
 * @param presence - `on`: away is on. `standby`: the session serves team posts.
 * @param link - The state of the Slack channel.
 * @returns Two spaces and the badge, or an empty string while the session is here.
 * @example presenceBadge({ on: false, standby: true }, 'up') // '  standby(slack)', with colours
 * @example presenceBadge({ on: false, standby: false }, 'down') // ''
 */
export function presenceBadge(presence: { on: boolean; standby: boolean }, link: SlackState): string {
  if (!presence.standby && !presence.on) return ''
  const word = presence.standby ? `${sgr(ACCENT)}standby` : `${sgr(CORAL)}away`
  const slack = link === 'off' ? '' : link === 'up' ? `(${sgr(STEEL)}slack${RESET})` : `(${sgr(CORAL)}slack down${RESET})`
  return `  ${word}${RESET}${slack}`
}

const markText = () =>
  `${sgr(ACCENT)}▲ shark${RESET}  ${modeText()}${presenceBadge(away, slackLink.state)}  ${contextBar()}${modelText()}${costText()}`

const TIP_LABEL = 'shark tip'
let tips: TipEntry[] = []
let tipHistory: TipHistory = EMPTY_HISTORY
let tipsLoaded = false

/** Reads the tips for the session and starts a new session in the shared tip history. */
export async function startTips($: EngineInterface) {
  tips = await readTips($)
  tipHistory = nextSession(await loadTipHistory($), tips.map(t => t.id))
  tipsLoaded = true
  await saveTipHistory($, tipHistory)
}

/** The tip for this turn: the next one by the picker, with the history saved; none when no tip is a candidate. */
async function nextTip($: EngineInterface) {
  if (!tipsLoaded) {
    tips = await readTips($)
    tipHistory = await loadTipHistory($)
    tipsLoaded = true
  }
  const picked = pickTip(tips, tipHistory)
  if (picked === null) return { id: null }
  tipHistory = picked.history
  await saveTipHistory($, tipHistory)
  return { id: picked.entry.id, text: picked.entry.text, label: TIP_LABEL }
}

/** Registers the status line, the spinner words, the tips and the session facts that the status line shows. */
export const registerStatus = (on: On, cfg: StatusOptions) => {
  if (cfg.statusLine !== 'command') on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    try {
      const { context, cost } = await $.session.usage()
      contextPercent = context.percent
      if (cost !== undefined) costUsd = cost.usd
      modelName = await $.session.model()
    } catch {}
    const mark = markText()
    const text = cfg.statusLine === 'shark+command' && e.props.text !== null ? `${mark}  ${e.props.text}` : mark
    return next({ ...e, props: { ...e.props, text } })
  })

  on('session.compact', async ($, e, next) => {
    const done = await next(e)
    $.clock.after(COMPACT_REDRAW_MS, () => $.ui.invalidate('ui.render'))
    return done
  })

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
      if (!facts.operatorOn) facts.operatorOn = await operatorMarked($)
      facts.working = false
      verbTimer?.cancel()
      verbTimer = undefined
      await refreshBoardIfOpen($)
    }
    $.ui.invalidate('ui.render')
    return done
  })

  on('session.state', ($, e, next) => {
    facts.needsYou = e.status === 'waiting' ? (e.waitingFor ?? 'input needed') : null
    $.ui.invalidate('ui.render')
    return next(e)
  }).catch(($, e, next) => next(e))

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

  if (cfg.tips) on('ui.tip', $ => nextTip($))
}
