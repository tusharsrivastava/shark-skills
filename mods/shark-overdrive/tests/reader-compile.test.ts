import type { EngineInterface } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { typesetDoc } from '../src/features/reader/typeset-run'
import { parseMarkdown } from '../src/model/markdown'

// Decision fa90 (review round 1, lane 6 O1): the `.typ` copy of a document is removed after the compile, also when the compile fails.
// A plain stand-in for the parts of the engine that the compile uses: the test engine runs hooks, it has no `$.fs` to call.
const fakeEngine = (compile: 'ok' | 'fails' | 'throws') => {
  const written: string[] = []
  const removed: string[] = []
  const run = async (argv: string[]) => {
    if (argv.includes('compile') && compile === 'throws') throw new Error('typst killed')
    const code = argv.includes('compile') && compile === 'fails' ? 1 : 0
    return { exitCode: code, stdout: '', stderr: code === 0 ? '' : 'error: boom', isStdoutTruncated: false, isStderrTruncated: false }
  }
  const $ = {
    env: { get: async () => '/h' },
    fs: {
      list: async () => [{ name: 'shark' }],
      exists: async (path: string) => !path.endsWith('plugin-roots') && !path.endsWith('.png'),
      read: async () => '/kit',
      write: async (path: string) => void written.push(path),
      remove: async (path: string) => void removed.push(path),
    },
    process: { run },
    ui: { log: () => undefined },
  } as unknown as EngineInterface
  return { $, written, removed }
}
const blocks = parseMarkdown('Some text.').blocks

test('a failed compile leaves no .typ copy', async () => {
  const { $, written, removed } = fakeEngine('fails')
  expect(await typesetDoc($, blocks, 80, {})).toBeNull()
  expect(written.length).toBe(1)
  expect(removed).toEqual(written)
})

test('a compile that ends with an error leaves no .typ copy', async () => {
  const { $, written, removed } = fakeEngine('throws')
  await expect(typesetDoc($, blocks, 80, {})).rejects.toThrow('typst killed')
  expect(written.length).toBe(1)
  expect(removed).toEqual(written)
})

test('a compile that works leaves no .typ copy either', async () => {
  const { $, written, removed } = fakeEngine('ok')
  await typesetDoc($, blocks, 80, {})
  expect(written.length).toBe(1)
  expect(removed).toEqual(written)
})
