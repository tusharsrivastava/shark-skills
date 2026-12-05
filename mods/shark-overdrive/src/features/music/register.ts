/**
 * The music feature: the `/shark-music` command, the join at session start, the leave at session end, and the poll
 * that keeps the board's status fresh. It reads the player only through `kit/player.ts`.
 */
import type { CommandRunInput, EngineInterface as Engine, On } from 'claude-code'
import { facts } from '../session-facts'
import { playerEnsure, playerLeave, playerPlay, playerSend, playerStatus, type PlayerAnswer } from '../../kit/player'
import { commandPlan, summaryOf, USAGE_TEXT } from '../../model/music'

const COMMAND = 'shark-music'
const BOARD_PANE = 'shark-board'
const POLL_MS = 2000
const LEAVE_MS = 1000
const LEAVE_REASONS: readonly string[] = ['prompt_input_exit', 'logout', 'other', 'unload']

let poll: { cancel: () => void } | undefined
let isEnsuring = false

function setAnswer($: Engine, answer: PlayerAnswer) {
  if (facts.music === null) return
  facts.music.answer = answer
  $.ui.invalidate('ui.render')
}

async function registerCommand($: Engine) {
  try {
    await $.command.register({
      name: COMMAND,
      description: 'The lofi player: play, pause, next, volume N, playlist X, shuffle on|off, status',
      argumentHint: '[play|pause|next|volume N|playlist X|shuffle on|off|status]',
    })
  } catch (error) {
    $.ui.log(`shark-overdrive: /${COMMAND} not registered: ${String(error)}`)
  }
}

/** Starts the player without waiting: the session start must not wait for a slow daemon. */
function ensureLater($: Engine) {
  if (facts.music === null) return
  isEnsuring = true
  void playerEnsure($, facts.music).then(answer => {
    isEnsuring = false
    setAnswer($, answer)
  })
}

async function pollOnce($: Engine) {
  if (isEnsuring || facts.music === null) return
  try {
    if ((await $.ui.panes()).some(pane => pane.id === BOARD_PANE && pane.isShown)) setAnswer($, await playerStatus($))
  } catch (error) {
    $.ui.log(`shark-overdrive: music poll failed: ${String(error)}`)
  }
}

async function answerCommand($: Engine, e: CommandRunInput) {
  const music = facts.music
  if (music === null) return { text: `/${COMMAND} is off.` }
  const plan = commandPlan(e.args, await $.session.root())
  if (plan.kind === 'usage') return { text: USAGE_TEXT }
  const answer = plan.kind === 'status' ? await playerStatus($) : plan.kind === 'start' ? await playerPlay($, music) : await playerSend($, plan.words)
  if (answer.kind === 'status') setAnswer($, answer)
  return { text: summaryOf(answer) }
}

/**
 * Runs at the session start, from the one `session.start` hook of the mod. With `music` on it registers the command,
 * starts the player without waiting, and starts the poll. With `music` off it runs one `leave` for an interactive session.
 *
 * @param isInteractive - False for a `-p` run and the SDK: they start no player and no poll.
 */
export async function startMusic($: Engine, isInteractive: boolean) {
  if (facts.music === null) {
    if (isInteractive) void playerLeave($, LEAVE_MS)
    return
  }
  await registerCommand($)
  if (!isInteractive) return
  ensureLater($)
  poll?.cancel()
  poll = $.clock.every(POLL_MS, () => void pollOnce($))
}

/**
 * Registers the music feature: the session end hook and the `/shark-music` command.
 * The caller calls it only when the `music` setting is on.
 *
 * @param on - The engine's event registrar.
 * @param playlist - The `musicPlaylist` setting.
 * @param cache - The `musicCache` setting.
 */
export const registerMusic = (on: On, playlist: string, cache: string) => {
  facts.music = { playlist, cache, answer: null }

  on('session.end', async ($, e, next) => {
    if (LEAVE_REASONS.includes(e.reason)) await playerLeave($, LEAVE_MS)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async ($, e) => answerCommand($, e)).catch(($, e, next) =>
    next.called ? next(e) : { text: `/${COMMAND} failed; see the debug log.` },
  )
}
