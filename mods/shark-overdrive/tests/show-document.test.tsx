import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

// Decision 4919 (review round 1, lane 6 F1): the model's `show_document` opens a file only when its real path is inside the
// session root or a directory added to the session. The user's /shark-read is not held to that.
const TOOL = 'mcp__shark-overdrive__show_document'

/** `real` maps a path to where it lands (a link), else it lands on itself; `directories` is the engine's list, undefined when it keeps none. */
const setup = (on: On, real: Record<string, string>, directories: string[] | undefined) => {
  const opened: string[] = []
  const state: Record<string, unknown> = {}
  on('session.root', () => ({ value: '/w' }))
  on('session.cwd', () => ({ value: '/w' }))
  on('env.get', () => ({ value: '' }))
  on('state.get', (_, e) => {
    if ((e as { plugin: string }).plugin === 'engine') return { value: { value: directories === undefined ? undefined : { rules: [], directories: directories.map(path => ({ path, source: 'session' })) }, version: 1 } } as never
    return { value: { value: state[e.key], version: 1 } } as never
  })
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false, version: 1, realPath: real[e.path] ?? e.path } }) as never)
  on('fs.exists', () => ({ value: true }))
  on('fs.read', () => ({ value: '# Title\n\ntext' }))
  on('ui.place', (_, e) => { opened.push(e.id); return { value: undefined } as never })
  return opened
}

const show = ($: { tool: { call: (e: never) => Promise<unknown> } }, path: string) => $.tool.call({ tool: TOOL, path } as never)
const verdict = (r: unknown) => JSON.stringify(r)

describe('show_document and the session directories', () => {
  test('a file inside the session root opens', async ($, on) => {
    const opened = setup(on, {}, [])
    const r = verdict(await show($, 'docs/a.md'))
    expect(r).toContain('reading docs/a.md')
    expect(opened.length).toBe(1)
  })

  test('a symbolic link out of the project is refused', async ($, on) => {
    const opened = setup(on, { '/w/docs/link.md': '/etc/outside.md' }, [])
    const r = verdict(await show($, 'docs/link.md').catch(e => String(e)))
    expect(r).toContain('inside the project')
    expect(opened).toEqual([])
  })

  test('an absolute path and a path with .. that leave the root are refused', async ($, on) => {
    const opened = setup(on, {}, [])
    expect(verdict(await show($, '/etc/outside.md').catch(e => String(e)))).toContain('inside the project')
    expect(verdict(await show($, '../x/outside.md').catch(e => String(e)))).toContain('inside the project')
    expect(opened).toEqual([])
  })

  test('a directory added to the session opens; with no list from the engine, the root only', async ($, on) => {
    const added = setup(on, {}, ['/extra'])
    expect(verdict(await show($, '/extra/notes.md'))).toContain('reading /extra/notes.md')
    expect(added.length).toBe(1)
  })

  test('the engine gives no list: a directory outside the root is refused', async ($, on) => {
    const opened = setup(on, {}, undefined)
    expect(verdict(await show($, '/extra/notes.md').catch(e => String(e)))).toContain('inside the project')
    expect(verdict(await show($, 'docs/a.md'))).toContain('reading docs/a.md')
    expect(opened.length).toBe(1)
  })

  test('a name that only starts like the root is not inside it', async ($, on) => {
    const opened = setup(on, {}, [])
    expect(verdict(await show($, '/w2/a.md').catch(e => String(e)))).toContain('inside the project')
    expect(opened).toEqual([])
  })

  test('/shark-read typed by the user opens a file outside the project', async ($, on) => {
    const opened = setup(on, {}, [])
    const r = verdict(await $.command.run({ command: 'shark-read', args: '/etc/outside.md' } as never))
    expect(r).toContain('reading /etc/outside.md')
    expect(opened.length).toBe(1)
  })

  test('a command reply does not name the plugin, which the engine shows in front of it (review N1)', async ($, on) => {
    setup(on, {}, [])
    const r = (await $.command.run({ command: 'shark-read', args: 'docs/a.md' } as never)) as { text?: string }
    expect(r.text).toMatch(/^reading docs\/a\.md/)
  })
})
