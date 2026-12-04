import type { EngineInterface as Engine } from 'claude-code'
import { fromBase64, pngSize, type ImageSrc, type PngInfo } from '../../model/png'
import type { Block } from '../../model/markdown'

/** Reads a local PNG's pixel size from its header; null when the file is missing, unreadable or not a PNG. */
export async function pngInfo($: Engine, path: string): Promise<PngInfo> {
  if (!/\.png$/i.test(path)) return null
  try {
    if (!(await $.fs.exists(path))) return null
    const head = await $.fs.read(path, { as: 'bytes', length: 24 })
    const size = pngSize(fromBase64(head.base64))
    return size === null || size.width === 0 ? null : { path, ...size, source: await imageSource($, path) }
  } catch {
    return null
  }
}

const MAX_BYTES_PER_READ = 4 * 1024 * 1024
const bytesCache = new Map<string, string>()

const fileSource = (path: string): ImageSrc => ({ file: path, format: 'png' })

async function imageSource($: Engine, path: string): Promise<ImageSrc> {
  const cached = bytesCache.get(path)
  if (cached !== undefined) return { png: cached }
  try {
    const { size } = await $.fs.stat(path)
    if (size <= MAX_BYTES_PER_READ) {
      const read = await $.fs.read(path, { as: 'bytes' })
      bytesCache.set(path, read.base64)
      return { png: read.base64 }
    }
  } catch {
    return fileSource(path)
  }
  return fileSource(path)
}

/** Reads the local PNG images of a document by their `src`; a remote or non-PNG image maps to null. */
export async function imagesOf($: Engine, doc: string, blocks: Block[]) {
  const dir = doc.slice(0, doc.lastIndexOf('/'))
  const out: Record<string, PngInfo> = {}
  for (const b of blocks) {
    if (b.kind !== 'image' || b.src in out) continue
    out[b.src] = /^[a-z]+:/i.test(b.src) ? null : await pngInfo($, b.src.startsWith('/') ? b.src : `${dir}/${b.src.replace(/^\.\//, '')}`)
  }
  return out
}
