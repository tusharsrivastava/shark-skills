import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

// The engine refuses a drawing with more than 2 MiB of picture bytes, and the row then stays empty (seen 2026-12-29).
const CHARS_PER_PAGE = 1800
const PNG_HEAD = 'iVBORw0KGgoAAAANSUhEUgAABjAAAAPW'

/** A session in a terminal with pictures: `source` is the document, and each Typst page or image is `pageBytes` long. */
const session = (on: On, source: string, pageBytes: number, env: Record<string, string> = { TERM: 'xterm-kitty' }) => {
  const rows: string[] = []
  const logs: string[] = []
  const files = new Map<string, string>()
  const state: Record<string, unknown> = {}
  const picture = PNG_HEAD + 'A'.repeat(Math.floor(pageBytes / 3) * 4 - PNG_HEAD.length)
  on('session.root', () => ({ value: '/w' }))
  on('session.cwd', () => ({ value: '/w' }))
  on('process.hookEnv', () => ({ value: {} }))
  on('env.get', (_, e) => ({ value: e.name in env ? env[e.name] : /TERM/.test(e.name) ? undefined : '/h' }) as never)
  on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }) as never)
  on('state.set', (_, e) => { state[e.key] = (e as { value: unknown }).value; return { value: { isSet: true, version: 2 } } as never })
  on('fs.exists', (_, e) => ({ value: e.path.startsWith('/h/reader') || e.path.includes('reader-cache') ? files.has(e.path) : !e.path.endsWith('plugin-roots') }))
  on('fs.list', (_, e) => {
    if (!e.path.includes('reader-cache')) return { value: [{ name: 'shark', kind: 'dir' }] } as never
    return { value: [...files.keys()].map(path => ({ name: path.slice(path.lastIndexOf('/') + 1), kind: 'file' })) } as never
  })
  on('fs.read', (_, e) => {
    if ((e as { as?: string }).as === 'bytes') return { value: { base64: (e as { length?: number }).length === 24 ? PNG_HEAD : picture } } as never
    return { value: e.path.endsWith('plugin-root') ? '/kit' : source }
  })
  on('fs.stat', () => ({ value: { kind: 'file', size: pageBytes, mtimeMs: 1, isLink: false, version: 1 } }) as never)
  on('fs.write', (_, e) => { files.set(e.path, String((e as { text?: string; content?: string }).text ?? (e as { content?: string }).content ?? '')); return { value: undefined } as never })
  on('fs.remove', (_, e) => { files.delete(e.path); return { value: undefined } as never })
  on('process.run', (_, e) => {
    const typ = e.argv.find(a => a.endsWith('.typ'))
    if (typ !== undefined) {
      const pages = Math.ceil((files.get(typ) ?? '').length / CHARS_PER_PAGE)
      for (let p = 1; p <= pages; p += 1) files.set(`${typ.slice(0, -4)}-${p}.png`, '')
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.place', (_, e) => { rows.push(e.id); return { value: { isPlaced: true, requestId: e.id } } as never })
  return { rows, logs }
}

type Engine = Parameters<Parameters<typeof test>[1]>[0]

const drawn = async ($: Engine, id: string) => {
  const ui = await $.ui.mount({ plugin: 'shark-overdrive', component: 'Placed', requestId: id, surface: 'terminal', props: { id, plugin: 'shark-overdrive' }, viewport: { columns: 126, rows: 50 } } as never)
  const texts = ((await ui.findAll({ type: 'Text' })) as { text: string }[]).map(t => t.text)
  const images = await ui.findAll({ type: 'Image' })
  await ui.unmount()
  return { text: texts.join('\n'), images: images.length }
}

const read = ($: Engine) => $.command.run({ command: 'shark-read', args: 'docs/long.md' } as never)
const paragraph = (i: number) => `Paragraph ${i} ${'word '.repeat(60)}`
const long = ['# Long', ...Array.from({ length: 58 }, (_, i) => paragraph(i))].join('\n\n')

describe('the picture limit of one drawing', () => {
  test('a long document gets more than one row, and each row draws its page pictures', async ($, on) => {
    const { rows } = session(on, long, 300_000)
    await read($)
    expect(rows.length).toBeGreaterThan(1)
    for (const id of rows) expect((await drawn($, id)).images).toBeGreaterThan(0)
  })

  test('the first row has the title, and each later row says which part it is', async ($, on) => {
    const { rows } = session(on, long, 300_000)
    await read($)
    expect((await drawn($, rows[0] ?? '')).text).toContain('sections')
    expect((await drawn($, rows[1] ?? '')).text).toContain(`part 2 of ${rows.length}`)
  })

  test('a short document keeps one row', async ($, on) => {
    const { rows } = session(on, '# Short\n\ntext', 300_000)
    await read($)
    expect(rows.length).toBe(1)
    expect((await drawn($, rows[0] ?? '')).images).toBe(1)
  })

  test('a row whose pages are over the limit is drawn as text, and the log says so', async ($, on) => {
    const { rows, logs } = session(on, `# Heavy\n\n${paragraph(1)}\n\n${'long '.repeat(900)}`, 1_500_000)
    await read($)
    const row = await drawn($, rows[0] ?? '')
    expect(row.images).toBe(0)
    expect(row.text).toContain('Paragraph 1')
    expect(logs.join('\n')).toContain('drawn as text')
  })
})

// iTerm2 gets a whole page picture again on each scroll step, and shows a blank page while it is partly in view (measured 2026-12-29).
describe('typeset in iTerm2', () => {
  const TYPESET = { options: { reader: 'typeset' } }
  const terminals: [string, Record<string, string>][] = [
    ['iTerm2', { TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app' }],
    ['tmux inside iTerm2', { TERM: 'tmux-256color', TERM_PROGRAM: 'tmux', LC_TERMINAL: 'iTerm2' }],
  ]
  for (const [name, env] of terminals) {
    test(`${name} gets one row of text, and the answer says why`, TYPESET, async ($, on) => {
      const { rows } = session(on, long, 300_000, env)
      const answer = await read($)
      expect(rows.length).toBe(1)
      const row = await drawn($, rows[0] ?? '')
      expect(row.images).toBe(0)
      expect(row.text).toContain('Paragraph 57')
      expect(JSON.stringify(answer)).toContain('iTerm2 cannot scroll page pictures')
    })
  }

  test('another terminal still gets the page pictures', TYPESET, async ($, on) => {
    const { rows } = session(on, long, 300_000, { TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm' })
    const answer = await read($)
    expect((await drawn($, rows[0] ?? '')).images).toBeGreaterThan(0)
    expect(JSON.stringify(answer)).not.toContain('iTerm2')
  })
})
