import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// Decision 5354 (review round 1, lane 5 O2): a Bash call that wrote a new test record starts no grade scan while the pane is closed.
const setup = (on: On, open: boolean, tests: { text: string }) => {
  const asked: string[] = []
  const state: Record<string, unknown> = {}
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('env.get', () => ({ value: '/h' }))
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', (_, e) => ({ value: !e.path.endsWith('plugin-roots') }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('plugin-root') ? '/kit' : tests.text }))
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.panes', () => ({ value: open ? [{ id: 'shark-board' }] : [] }) as never)
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    if (line.includes('grade')) asked.push(line)
    const isPaths = e.argv.includes('paths')
    return { value: { exitCode: 0, stdout: isPaths ? '{"paths":{"testsFile":"x/tests.json"}}' : '{}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', exitCode: 0 } }) as never)
  return asked
}

const bashTwice = async (bash: () => Promise<unknown>, clock: ReturnType<typeof mock.clock>, tests: { text: string }) => {
  await bash().catch(() => undefined)
  await clock.advance(1000)
  tests.text = 'b'
  await bash().catch(() => undefined)
  for (let i = 0; i < 5; i += 1) await clock.advance(300)
}

test('a closed pane does not start a grade scan after a test record changes', async ($, on) => {
  const clock = mock.clock(on)
  const tests = { text: 'a' }
  const asked = setup(on, false, tests)
  await bashTwice(() => $.tool.call({ tool: 'Bash', command: 'npm test' } as never), clock, tests)
  expect(asked).toEqual([])
})

test('an open pane draws a changed test record', async ($, on) => {
  const clock = mock.clock(on)
  const tests = { text: 'a' }
  const asked = setup(on, true, tests)
  await bashTwice(() => $.tool.call({ tool: 'Bash', command: 'npm test' } as never), clock, tests)
  expect(asked.length).toBeGreaterThan(0)
})
