import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// Owner, 2026-12-17 (D-20261217-1472): a branch switch, a commit or a push outside the session did not update the SESSION block.
// At session start the mod asks Claude Code to watch git's HEAD, its reflog and the remote-tracking refs; a change
// of one of them refreshes the open board one time.
const REV_PARSE = 'git rev-parse --path-format=absolute --git-dir --git-common-dir'
const REFRESH = 'git branch --show-current'
const WATCHED = ['/w/.git/worktrees/b/HEAD', '/w/.git/worktrees/b/logs/HEAD', '/w/.git/refs/remotes']

const setup = (on: On, open = true) => {
  const runs: string[] = []
  const state: Record<string, unknown> = {}
  on('classic.SessionStart', () => ({ watchPaths: ['/theirs'] }) as never)
  on('classic.FileChanged', () => ({}))
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [] }) as never)
  on('fs.exists', () => ({ value: false }))
  on('fs.read', () => ({ value: '' }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.panes', () => ({ value: open ? [{ id: 'shark-board' }] : [] }) as never)
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    runs.push(line)
    const stdout = line === REV_PARSE ? '/w/.git/worktrees/b\n/w/.git\n' : line === REFRESH ? 'b\n' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return runs
}

const start = ($: { classic: { SessionStart: (e: never) => Promise<unknown> } }) =>
  $.classic.SessionStart({ source: 'startup', cwd: '/w' } as never) as Promise<{ watchPaths?: string[] }>
const changed = ($: { classic: { FileChanged: (e: never) => Promise<unknown> } }, path: string) =>
  $.classic.FileChanged({ file_path: path, event: 'change', cwd: '/w' } as never)
const refreshes = (runs: string[]) => runs.filter(r => r === REFRESH).length

test('the session start asks to watch HEAD, the reflog and the remote-tracking refs, and keeps the paths of other hooks', async ($, on) => {
  setup(on)
  const answer = await start($)
  expect([...(answer.watchPaths ?? [])].sort()).toEqual(['/theirs', ...WATCHED].sort())
})

test('a burst of changes to watched git files refreshes the open board one time, after a short wait', async ($, on) => {
  const clock = mock.clock(on)
  const runs = setup(on)
  await start($)
  await changed($, '/w/.git/worktrees/b/HEAD')
  await changed($, '/w/.git/worktrees/b/logs/HEAD')
  await changed($, '/w/.git/refs/remotes/origin/b')
  expect(refreshes(runs)).toBe(0)
  await clock.advance(400)
  expect(refreshes(runs)).toBe(1)
})

test('a change to a file that is not watched refreshes nothing', async ($, on) => {
  const clock = mock.clock(on)
  const runs = setup(on)
  await start($)
  await changed($, '/w/src/a.ts')
  await changed($, '/w/.git/index')
  await clock.advance(400)
  expect(refreshes(runs)).toBe(0)
})

test('a closed board refreshes nothing', async ($, on) => {
  const clock = mock.clock(on)
  const runs = setup(on, false)
  await start($)
  await changed($, '/w/.git/worktrees/b/HEAD')
  await clock.advance(400)
  expect(refreshes(runs)).toBe(0)
})
