/**
 * The music feature: the `/shark-music` command, the join at session start, the leave at session end, and the watch
 * child that keeps the board's status fresh. It reads the player only through `kit/player.ts`.
 */
import type { CommandRunInput, EngineInterface as Engine, On } from 'claude-code'
import { facts } from '../session-facts'
import { playerEnsure, playerLeave, playerPlay, playerSend, playerStatus, playerWatch, type PlayerAnswer } from '../../kit/player'
import { commandPlan, SPINNER_FRAMES, summaryOf, USAGE_TEXT } from '../../model/music'

const COMMAND = 'shark-music'
const BOARD_PANE = 'shark-board'
const LEAVE_MS = 1000
const SPIN_MS = 250
const LEAVE_REASONS: readonly string[] = ['prompt_input_exit', 'logout', 'other', 'unload']

let spin: { cancel: () => void } | undefined
let isWatching = false

function setAnswer($: Engine, answer: PlayerAnswer) {
  if (facts.music === null) return
  facts.music.answer = answer
  spin?.cancel()
  $.ui.invalidate('ui.render')
  watchLater($)
}

/** Follows the status that the player pushes, until the watch child ends. One watch for each copy. */
async function watchPlayer($: Engine) {
  try {
    for await (const answer of playerWatch($)) setAnswer($, answer)
  } catch (error) {
    $.ui.log(`shark-overdrive: music watch failed: ${String(error)}`)
  } finally {
    isWatching = false
  }
}

/** Starts the watch when the answer is a status and none runs: a stopped watch starts again only by this rule. */
function watchLater($: Engine) {
  if (isWatching || facts.music === null || facts.music.answer?.kind !== 'status') return
  isWatching = true
  void watchPlayer($)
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
  void playerEnsure($, facts.music).then(answer => setAnswer($, answer))
}

function spinOnce($: Engine) {
  if (facts.music === null || facts.music.answer !== null) {
    spin?.cancel()
    return
  }
  facts.music.frame = (facts.music.frame + 1) % SPINNER_FRAMES.length
  $.ui.invalidate('ui.render')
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

/** Starts the answer and the spinner of this copy, without waiting for the player. */
function startPlayer($: Engine) {
  if (facts.music === null) return
  facts.music.frame = 0
  ensureLater($)
  spin?.cancel()
  spin = $.clock.every(SPIN_MS, () => spinOnce($))
}

/**
 * Runs at the session start, from the one `session.start` hook of the mod. With `music` on it registers the command,
 * starts the player without waiting, and follows its status with one watch child. With `music` off it runs one `leave` for an interactive session.
 *
 * @param isInteractive - False for a `-p` run and the SDK: they start no player and no watch.
 */
export async function startMusic($: Engine, isInteractive: boolean) {
  facts.isMusicStarted = true
  if (facts.music === null) {
    if (isInteractive) void playerLeave($, LEAVE_MS)
    return
  }
  await registerCommand($)
  if (isInteractive) startPlayer($)
}

/** Starts this copy at its first board draw when no `session.start` did: an options reload makes such a copy. */
function startOnDraw($: Engine) {
  if (facts.isMusicStarted) return
  facts.isMusicStarted = true
  if (facts.music === null) {
    void playerLeave($, LEAVE_MS)
    return
  }
  void registerCommand($)
  startPlayer($)
}

function registerCopy(on: On, music: typeof facts.music) {
  facts.music = music
  facts.isMusicStarted = false
  on('ui.render', { component: 'Pane', requestId: BOARD_PANE }, async ($, e, next) => {
    startOnDraw($)
    watchLater($)
    return next(e)
  }).catch(($, e, next) => next(e))
}

/**
 * Registers a copy with the `music` setting off: its first board draw sends one `leave`.
 *
 * @param on - The engine's event registrar.
 */
export const registerMusicOff = (on: On) => registerCopy(on, null)

/**
 * Registers the music feature: the session end hook and the `/shark-music` command.
 * The caller calls it only when the `music` setting is on.
 *
 * @param on - The engine's event registrar.
 * @param playlist - The `musicPlaylist` setting.
 * @param cache - The `musicCache` setting.
 */
export const registerMusic = (on: On, playlist: string, cache: string) => {
  registerCopy(on, { playlist, cache, answer: null, frame: 0 })

  on('session.end', async ($, e, next) => {
    if (LEAVE_REASONS.includes(e.reason)) await playerLeave($, LEAVE_MS)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async ($, e) => answerCommand($, e)).catch(($, e, next) =>
    next.called ? next(e) : { text: `/${COMMAND} failed; see the debug log.` },
  )
}
