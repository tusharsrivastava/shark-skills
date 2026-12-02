import { describe, expect, mock, test } from 'claude-code/testing'

// D-20261202-b376: the mod keeps no logic for an older kit. A kit that has no `paths` command makes the Health block
// say so in one line; the current kit shows no such line.
const PANE = {
  plugin: 'shark-overdrive',
  component: 'Pane',
  requestId: 'shark-board',
  props: { title: 'shark', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
  surface: 'terminal',
} as const
const LINE = /unsupported kit version/

type Use = Parameters<typeof mock.clock>[0]
const answer = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
const PATHS = { reviewHook: '/kit/hooks/health-review.mjs', decisionsScript: '/kit/d.mjs', testsFile: '/w/tests.json', operatorDir: '/w/operator' }

/** A session in `root` with the kit in /kit. `paths` is what `health.mjs paths --json` prints: an old kit has no such command. */
const session = (on: Use, root: string, paths: { stdout: string; exitCode: number }) => {
  const state: Record<string, unknown> = {}
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => {
    state[e.key] = (e as { value: unknown }).value
    return { value: { isSet: true, version: 2 } } as never
  })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : '' }))
  on('session.root', () => ({ value: root }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('tool.register', () => ({ value: { tool: 'x' } }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'shark-board', title: 'shark', isShown: true, isFocused: false, isPlaced: true }] }) as never)
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') return answer(e.argv.includes('--porcelain') ? '' : 'main\n')
    if (e.argv.includes('paths')) return answer(paths.stdout, paths.exitCode)
    if (e.argv.includes('review')) return answer('{"code":0,"status":"clean","findings":[],"notVerified":[],"files":[]}')
    return answer('', 1)
  })
}
const settle = async (clock: { advance: (ms: number) => Promise<unknown> }) => {
  for (let i = 0; i < 5; i += 1) await clock.advance(10)
}

describe('the Health block and the version of the kit', () => {
  test('a kit without the paths command: one line says the version is not supported', async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/old-kit', { stdout: 'health.mjs: unknown command "paths"', exitCode: 2 })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.findAll({ type: 'Text', text: LINE })).toHaveLength(1)
    await ui.unmount()
  })

  test('the current kit: no such line', async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/new-kit', { stdout: JSON.stringify({ code: 0, paths: PATHS }), exitCode: 0 })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Text', text: LINE })).toBeUndefined()
    await ui.unmount()
  })
})
