import type { EngineInterface } from 'claude-code'

// PNG files for the reader: the pixel size from the header, read without a
// decoder. Used for images in documents and for the typeset pictures.

type Engine = EngineInterface

export type ImageSrc = { png: string } | { file: string; format: 'png' }
export type PngInfo = { path: string; width: number; height: number; source: ImageSrc } | null

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Standard base64 to bytes (the runtime may lack Uint8Array.fromBase64). */
export const fromBase64 = (text: string) => {
  const clean = text.replace(/=+$/, '')
  const out: number[] = []
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].reduce((acc, k) => (acc << 6) | Math.max(0, B64.indexOf(clean[i + k] ?? 'A')), 0)
    out.push((n >> 16) & 255, (n >> 8) & 255, n & 255)
  }
  return out.slice(0, Math.floor((clean.length * 3) / 4))
}

/** Width and height from a PNG header (24 bytes), or null when it is not a PNG. */
export const pngSize = (bytes: number[]) => {
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  if (!isPng || bytes.length < 24) return null
  const u32 = (at: number) => (((bytes[at] ?? 0) << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)) >>> 0
  return { width: u32(16), height: u32(20) }
}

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

/** The rows a picture of `columns` cells needs: a terminal cell is about twice as tall as wide. */
export const rowsFor = (columns: number, info: { width: number; height: number }) =>
  Math.max(2, Math.min(255, Math.round((columns * info.height) / info.width / 2)))
