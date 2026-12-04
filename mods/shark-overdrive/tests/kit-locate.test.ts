import type { EngineInterface } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { sharkDataDir, SCRIPT } from '../src/kit/locate'

// T-20261203-0c1e, seen 2026-12-03: a second session with a kit copy in /tmp/shark wrote plugin-root last, and this
// session's pane read that kit. The pane must use the kit that its own session recorded.
const DATA = '/h/.claude/plugins/data'
const fakeEngine = (files: Record<string, string>, sessionId: string | undefined) =>
  ({
    env: { get: async (name: string) => (name === 'HOME' ? '/h' : undefined) },
    fs: {
      list: async (path: string) =>
        path === DATA ? [{ name: 'shark-inline' }] : Object.keys(files).filter(f => f.startsWith(`${path}/`)).map(f => ({ name: f.slice(path.length + 1) })),
      exists: async (path: string) => path in files || Object.keys(files).some(f => f.startsWith(`${path}/`)),
      read: async (path: string) => files[path] ?? '',
    },
    process: { hookEnv: async () => (sessionId === undefined ? {} : { CLAUDE_CODE_SESSION_ID: sessionId }) },
    ui: { log: () => undefined },
  }) as unknown as EngineInterface

const kits = {
  [`${DATA}/shark-inline/plugin-root`]: '/tmp/shark\n',
  [`${DATA}/shark-inline/plugin-roots/aaaa`]: '/tmp/shark\n',
  [`${DATA}/shark-inline/plugin-roots/bbbb`]: '/work/kit\n',
  [`${DATA}/shark-inline/sessions/s-1`]: '/work/kit\n',
  [`/tmp/shark/${SCRIPT}`]: '',
  [`/work/kit/${SCRIPT}`]: '',
}

test('the pane uses the kit that its own session recorded, not the last one', async () => {
  expect((await sharkDataDir(fakeEngine(kits, 's-1')))?.root).toBe('/work/kit')
})

test('without a record of its session, the pane uses the last kit', async () => {
  expect((await sharkDataDir(fakeEngine(kits, 's-2')))?.root).toBe('/tmp/shark')
  expect((await sharkDataDir(fakeEngine(kits, undefined)))?.root).toBe('/tmp/shark')
})
