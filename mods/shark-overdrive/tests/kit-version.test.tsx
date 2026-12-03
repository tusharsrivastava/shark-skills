import { describe, expect, mock, test } from 'claude-code/testing'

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
const session = (on: Use, root: string, paths: { stdout: string; exitCode: number } | { fails: string }) => {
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
    if (e.argv.includes('paths')) {
      if ('fails' in paths) throw new Error(paths.fails)
      return answer(paths.stdout, paths.exitCode)
    }
    if (e.argv.includes('review') || e.argv.includes('state')) return answer('{"code":0,"state":{"review":{"status":"clean","findings":[],"files":0,"stale":[]}},"status":"clean","findings":[],"notVerified":[],"files":[]}')
    return answer('', 1)
  })
}
const settle = async (clock: { advance: (ms: number) => Promise<unknown> }) => {
  for (let i = 0; i < 5; i += 1) await clock.advance(10)
}

describe('the Health block and the version of the kit (D-20261202-b376)', () => {
  test('a kit without the paths command: the header and the block say the version is not supported', async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/old-kit', { stdout: 'health.mjs: unknown command "paths"', exitCode: 2 })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.findAll({ type: 'Text', text: LINE })).toHaveLength(2)
    await ui.unmount()
  })

  test('a kit whose paths answer has no paths object: the same two lines', async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/no-paths-kit', { stdout: JSON.stringify({ code: 0 }), exitCode: 0 })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.findAll({ type: 'Text', text: LINE })).toHaveLength(2)
    await ui.unmount()
  })

  test('a kit that times out on paths: not verified with the reason, no version line', async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/slow-kit', { fails: 'paths timed out' })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Text', text: LINE })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /not verified: \S/ })).toBeDefined()
    await ui.unmount()
  })

  test('a kit that fails to run paths: not verified with the reason, no version line', async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/broken-kit', { stdout: 'TypeError: boom', exitCode: 1 })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Text', text: LINE })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /not verified: .*exit 1/ })).toBeDefined()
    await ui.unmount()
  })

  test('an old kit with the Health block hidden: the header says it (D-20261202-5528)', { options: { dockSections: 'waiting,session' } }, async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/old-kit-hidden', { stdout: 'health.mjs: unknown command "paths"', exitCode: 2 })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.findAll({ type: 'Text', text: LINE })).toHaveLength(1)
    await ui.unmount()
  })

  test('an old kit with the Health block shown: the header and the block both say it', async ($, on) => {
    const clock = mock.clock(on)
    session(on, '/old-kit-shown', { stdout: 'health.mjs: unknown command "paths"', exitCode: 2 })
    await $.command.run({ command: 'shark-pane', args: '' } as never)
    await settle(clock)
    const ui = await $.ui.mount(PANE)
    expect(await ui.findAll({ type: 'Text', text: LINE })).toHaveLength(2)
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
