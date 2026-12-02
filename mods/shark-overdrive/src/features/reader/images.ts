import type { EngineInterface } from 'claude-code'
import { fromBase64, pngSize, type ImageSrc, type PngInfo } from '../../model/png'
import type { Block } from '../../model/markdown'
import type { ImageInfo } from '../../views/reader/doc'

// PNG files for the reader: the pixel size from the header, read without a
// decoder. Used for images in documents and for the typeset pictures.

type Engine = EngineInterface


/** A local PNG with its size, or null (missing, not a PNG, unreadable). */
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

const MAX_BYTES = 4 * 1024 * 1024 // one read; a larger picture is passed as a file (kitty, Ghostty)
const bytesCache = new Map<string, string>()

/**
 * A picture source for `Image`. Bytes (`png`) draw in iTerm2, kitty and Ghostty;
 * a `file` source draws only in kitty and Ghostty, so bytes are the default and
 * the file is the fallback for a picture over 4 MiB. Cached by path: the
 * reader's cache names change with their content.
 */
export async function imageSource($: Engine, path: string): Promise<ImageSrc> {
  const cached = bytesCache.get(path)
  if (cached !== undefined) return { png: cached }
  try {
    // One read is at most 4 MiB: check the size first, never send a cut picture.
    const { size } = await $.fs.stat(path)
    if (size <= MAX_BYTES) {
      const read = await $.fs.read(path, { as: 'bytes' })
      bytesCache.set(path, read.base64)
      return { png: read.base64 }
    }
  } catch {
    // Fall back to the file.
  }
  return { file: path, format: 'png' }
}

/** The local PNG images of a document, by their `src`; others (remote, not PNG) are null: alt text. */
export async function imagesOf($: Engine, doc: string, blocks: Block[]) {
  const dir = doc.slice(0, doc.lastIndexOf('/'))
  const out: Record<string, ImageInfo> = {}
  for (const b of blocks) {
    if (b.kind !== 'image' || b.src in out) continue
    out[b.src] = /^[a-z]+:/i.test(b.src) ? null : await pngInfo($, b.src.startsWith('/') ? b.src : `${dir}/${b.src.replace(/^\.\//, '')}`)
  }
  return out
}
