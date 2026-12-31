import type { EngineInterface as Engine } from 'claude-code'
import type { Block } from '../../model/markdown'
import { pngInfo } from './images'
import { hashOf, toSegments } from '../../views/reader/typst'
import { sharkDataDir } from '../../kit/locate'
import type { TypesetPart } from '../../model/png'

const PT_PER_COLUMN = 6.6
let typst: { bin: string; cache: string } | null | undefined

async function findTypst($: Engine): Promise<{ bin: string; cache: string } | null> {
  const shark = await sharkDataDir($)
  if (shark === null) return null
  for (const bin of [`${shark.data}/bin/typst`, 'typst']) {
    try {
      const r = await $.process.run([bin, '--version'], { timeoutMs: 5000 })
      if (r.exitCode === 0) return { bin, cache: `${shark.data}/reader-cache` }
    } catch {
      continue
    }
  }
  return null
}

/** Tells whether Typst runs on this machine. The lookup runs once for each module load. */
export async function hasTypst($: Engine) {
  if (typst === undefined) typst = await findTypst($)
  return typst !== null
}

async function pagesOf($: Engine, cache: string, base: string): Promise<string[]> {
  const files = (await $.fs.list(cache)).map(e => e.name).filter(n => n.startsWith(`${base}-`) && n.endsWith('.png'))
  const page = (n: string) => Number(n.slice(base.length + 1, -4))
  return files.sort((a, b) => page(a) - page(b)).map(n => `${cache}/${n}`)
}

/** Compiles `<name>.typ`, then removes it also when the compile fails (decision fa90). */
async function compileAndForget($: Engine, bin: string, name: string) {
  try {
    return await $.process.run([bin, 'compile', '--root', '/', '--format', 'png', '--ppi', '144', `${name}.typ`, `${name}-{p}.png`], { timeoutMs: 60_000 })
  } finally {
    await $.fs.remove(`${name}.typ`).catch((error: unknown) => $.ui.log(`shark-overdrive: ${name}.typ not removed: ${String(error)}`, { to: 'debug' }))
  }
}

async function compilePart($: Engine, source: string): Promise<TypesetPart[] | null> {
  if (typst === undefined || typst === null) return null
  const base = hashOf(source)
  const name = `${typst.cache}/${base}`
  if (!(await $.fs.exists(`${name}-1.png`))) {
    await $.process.run(['mkdir', '-p', typst.cache])
    await $.fs.write(`${name}.typ`, source)
    const r = await compileAndForget($, typst.bin, name)
    if (r.exitCode !== 0) {
      $.ui.log(`shark-overdrive: typst failed: ${r.stderr.slice(0, 300)}`, { to: 'debug' })
      return null
    }
  }
  const pages: TypesetPart[] = []
  for (const path of await pagesOf($, typst.cache, base)) {
    const info = await pngInfo($, path)
    if (info === null) return null
    pages.push({ kind: 'image', ...info })
  }
  return pages.length > 0 ? pages : null
}

/**
 * Typesets a document into page pictures and diagram blocks, cached in the shark tool folder's `reader-cache/`.
 * Returns null when Typst is missing or a compile fails.
 *
 * @param columns - The width of the drawing in terminal columns.
 * @param images - The absolute path of each document image by its `src`, or null.
 */
export async function typesetDoc($: Engine, blocks: Block[], columns: number, images: Record<string, string | null>): Promise<TypesetPart[] | null> {
  if (!(await hasTypst($))) return null
  const parts: TypesetPart[] = []
  for (const seg of toSegments(blocks, columns * PT_PER_COLUMN, images)) {
    if (seg.kind === 'block') {
      parts.push(seg)
      continue
    }
    const pages = await compilePart($, seg.source)
    if (pages === null) return null
    parts.push(...pages)
  }
  return parts
}
