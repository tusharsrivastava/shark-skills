import { mock } from 'claude-code/testing'
import type { MusicStatus } from '../types'

/** What the music tests share: a fake `player.mjs` behind `$.process.run` and `$.process.spawn`, and a session in which the mod can start. */
export type Use = Parameters<typeof mock.clock>[0]
export type Run = { argv: string[]; env: Record<string, string> | undefined; timeoutMs: number | undefined }
export type Spawn = { argv: string[]; env: Record<string, string> | undefined }
type Piece = { text: string } | { code: number }
export type Reply = { exitCode: number; stdout: string } | 'hang' | 'reject'

export const ROOT = '/plugin'
export const PLAYER = `${ROOT}/player/player.mjs`
export const PID = '4242'
export const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
  surface: 'terminal',
} as const

export const status = (over: Partial<MusicStatus> = {}): MusicStatus => ({
  v: 1,
  state: 'playing',
  sessions: 1,
  source: { id: 'lofijazz:the-whole-night', kind: 'lofijazz', title: 'The whole night', tracks: 10 },
  track: { index: 0, title: 'Cozy', artist: 'Purrple Cat', durationSec: 113, positionSec: 65, isLive: false },
  volume: 70,
  shuffle: false,
  credit: { text: 'Music by Purrple Cat', url: 'https://purrplecat.com', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' },
  art: null,
  error: null,
  ...over,
})

export const ok = (s: MusicStatus): Reply => ({ exitCode: 0, stdout: JSON.stringify(s) })
export const DOWN: Reply = { exitCode: 3, stdout: '' }

/** A fake watch child: the test says text on its stdout, or ends it with an exit code. */
function createFeed() {
  const pieces: Piece[] = []
  let wake = () => {}
  const push = (piece: Piece) => {
    pieces.push(piece)
    wake()
  }
  async function* read(): AsyncGenerator<{ stream: 'stdout'; text: string }, { value: { code: number; signal: null } }> {
    for (;;) {
      const piece = pieces.shift()
      if (piece === undefined) await new Promise<void>(resolve => (wake = resolve))
      else if ('code' in piece) return { value: { code: piece.code, signal: null } }
      else yield { stream: 'stdout', text: piece.text }
    }
  }
  return { read, say: (text: string) => push({ text }), end: (code: number) => push({ code }) }
}

/** The player verb of a run: `ensure`, `status`, or `send` with its words. */
export const verbOf = (run: Run) => (run.argv[2] === 'send' ? run.argv.slice(2).join(' ') : (run.argv[2] ?? ''))

/**
 * Fakes the engine around the mod: the hook environment, the session and the stores that the board reads.
 * `reply` decides the answer of each player run; any other process answers exit 1.
 */
export function player(on: Use, reply: (run: Run) => Reply, env: Record<string, string> = { CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PID: PID }, term = 'xterm') {
  const runs: Run[] = []
  const logs: string[] = []
  const commands: string[] = []
  const reads: string[] = []
  const state: Record<string, unknown> = {}
  const files: Record<string, string | 'reject'> = {}
  const spawns: Spawn[] = []
  const feeds: Array<ReturnType<typeof createFeed>> = []
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => {
    state[e.key] = (e as { value: unknown }).value
    return { value: { isSet: true, version: 2 } } as never
  })
  on('env.get', (_, e) => ({ value: e.name === 'TERM' ? term : e.name === 'TERM_PROGRAM' ? '' : '/h' }) as never)
  on('fs.list', (_, e) => { reads.push(`list ${e.path}`); return { value: [{ name: 'shark', kind: 'dir' }] } as never })
  on('fs.exists', (_, e) => { reads.push(`exists ${e.path}`); return { value: !e.path.endsWith('plugin-roots') } })
  on('fs.read', (_, e) => {
    reads.push(`read ${e.path}${e.as === 'bytes' ? ' as bytes' : ''}`)
    const file = files[e.path]
    if (file === 'reject') throw new Error('no such file')
    if (file !== undefined) return { value: { base64: file } } as never
    return { value: e.path.endsWith('plugin-root') ? '/kit' : '' } as never
  })
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('command.register', (_, e) => { commands.push(e.name); return { value: { command: e.name } } as never })
  on('tool.register', () => ({ value: { tool: 'x' } }))
  on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'shark-board', title: 'shark', isShown: shown.value, isFocused: true, isPlaced: true }] }) as never)
  on('process.hookEnv', () => ({ value: env }))
  const shown = { value: true }
  on('process.run', async (_, e) => {
    const run: Run = { argv: [...e.argv], env: e.init?.env, timeoutMs: e.init?.timeoutMs }
    if (run.argv[1] !== PLAYER) return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    runs.push(run)
    const answer = reply(run)
    if (answer === 'hang') return new Promise(() => {}) as never
    if (answer === 'reject') throw new Error('timed out')
    return { value: { exitCode: answer.exitCode, stdout: answer.stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('process.spawn', async function* (_, e) {
    spawns.push({ argv: [...e.argv], env: e.env })
    const feed = createFeed()
    feeds.push(feed)
    return (yield* feed.read()) as never
  })
  const lastFeed = () => feeds[feeds.length - 1]
  const say = (text: string) => lastFeed()?.say(text)
  const end = (code: number) => lastFeed()?.end(code)
  return { runs, logs, commands, reads, shown, files, spawns, say, end }
}

export const settle = async (clock: { advance: (ms: number) => Promise<unknown> }) => {
  for (let i = 0; i < 5; i += 1) await clock.advance(10)
}

/** The base64 of 16 x 8 RGBA pixels, all black and opaque, with the pixels of `paint` (`[x, y, r, g, b]`) set. */
export const pixels = (paint: Array<[number, number, number, number, number]> = [], size = 512) => {
  const bytes = new Uint8Array(size)
  for (let i = 3; i < size; i += 4) bytes[i] = 255
  for (const [x, y, r, g, b] of paint) bytes.set([r, g, b], (y * 16 + x) * 4)
  return btoa(String.fromCharCode(...bytes))
}
