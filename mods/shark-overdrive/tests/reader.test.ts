import { describe, expect, test } from 'claude-code/testing'

import { tokens } from '../hooks/reader/highlight'
import { parseMarkdown } from '../hooks/reader/markdown'
import { docPath, isMarkdown } from '../hooks/reader/path'
import { fromBase64, pngSize } from '../hooks/reader/png'

const kinds = (line: string, lang: string) => tokens(line, lang).map(t => `${t.kind}:${t.text}`)

describe('tokens', () => {
  test('TypeScript: keywords, strings, numbers, a trailing comment', async () => {
    expect(kinds("const total = round(x, 2) // 'half-up'", 'ts')).toEqual([
      'keyword:const',
      'plain: total = round(x, ',
      'number:2',
      'plain:) ',
      "comment:// 'half-up'",
    ])
  })

  test('Python and shell use # for comments; TypeScript does not', async () => {
    expect(kinds('return None # done', 'python').map(k => k.split(':')[0])).toEqual(['keyword', 'plain', 'keyword', 'plain', 'comment'])
    expect(kinds('a = "#ff0000"', 'ts')).toEqual(['plain:a = ', 'string:"#ff0000"'])
    expect(kinds('echo "hi" # note', 'bash')[0]).toBe('keyword:echo')
  })

  test('SQL keywords in any case; digits inside a name stay plain', async () => {
    expect(kinds('SELECT id FROM t1', 'sql')).toEqual(['keyword:SELECT', 'plain: id ', 'keyword:FROM', 'plain: t1'])
  })

  test('an unknown language is one plain token', async () => {
    expect(kinds('anything: 1 "x"', 'brainfuck')).toEqual(['plain:anything: 1 "x"'])
  })
})

describe('parseMarkdown: tasks and images', () => {
  test('task items carry their state; a plain item has none', async () => {
    const list = parseMarkdown('- [ ] write the test\n- [x] fix it\n- note').blocks[0]
    expect(list?.kind === 'list' ? list.items.map(i => [i.task, i.text]) : []).toEqual([
      [false, 'write the test'],
      [true, 'fix it'],
      [null, 'note'],
    ])
  })

  test('an image on its own line is an image block and ends the paragraph above', async () => {
    const blocks = parseMarkdown('Some text\n![The flow](docs/flow.png)\nmore').blocks
    expect(blocks.map(b => b.kind)).toEqual(['para', 'image', 'para'])
    const img = blocks[1]
    expect(img?.kind === 'image' ? [img.alt, img.src] : []).toEqual(['The flow', 'docs/flow.png'])
  })
})

describe('PNG size', () => {
  // The first 24 bytes of a 640 x 360 PNG.
  const HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 128, 0, 0, 1, 104]

  test('width and height from the IHDR header', async () => {
    expect(pngSize(HEAD)).toEqual({ width: 640, height: 360 })
    expect(pngSize([0xff, 0xd8, 0xff])).toBe(null) // a JPEG
  })

  test('base64 decodes back to the same bytes', async () => {
    expect(fromBase64('iVBORw0KGgoAAAANSUhEUgAAAoAAAAFo')).toEqual(HEAD)
    expect(fromBase64('Zm9v')).toEqual([102, 111, 111])
    expect(fromBase64('Zg==')).toEqual([102])
  })
})

describe('docPath', () => {
  // Seen 2026-11-29: `/shark-read @../../x/commands/settings.md` said "no file": the @ of the prompt's
  // file mention stayed in the path, and the path was read from the project root, not the session's directory.
  test('the @ of a file mention goes; a relative path is read from the session directory', async () => {
    expect(docPath('@../../x/commands/settings.md', '/p/.config/a/b')).toBe('/p/.config/x/commands/settings.md')
  })

  test('an absolute path stays; ./ and quotes go', async () => {
    expect(docPath('/abs/doc.md', '/p')).toBe('/abs/doc.md')
    expect(docPath('./docs/spec.md', '/p')).toBe('/p/docs/spec.md')
    expect(docPath('"docs/my spec.md"', '/p')).toBe('/p/docs/my spec.md')
  })
})

describe('isMarkdown', () => {
  // The show_document tool opens Markdown only (owner's choice, 2026-11-29); other files are shown the usual way.
  test('.md and .markdown, any case; other files no', async () => {
    expect(['a.md', 'docs/A.MD', 'x.markdown'].map(isMarkdown)).toEqual([true, true, true])
    expect(['a.ts', 'README', 'a.md.bak'].map(isMarkdown)).toEqual([false, false, false])
  })
})
