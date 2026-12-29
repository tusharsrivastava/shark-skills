import type { Block } from './markdown'
export type ImageSrc = { png: string } | { file: string; format: 'png' }
export type PngInfo = { path: string; width: number; height: number; source: ImageSrc } | null

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Decodes standard base64 text to bytes. */
export const fromBase64 = (text: string) => {
  const clean = text.replace(/=+$/, '')
  const out: number[] = []
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].reduce((acc, k) => (acc << 6) | Math.max(0, B64.indexOf(clean[i + k] ?? 'A')), 0)
    out.push((n >> 16) & 255, (n >> 8) & 255, n & 255)
  }
  return out.slice(0, Math.floor((clean.length * 3) / 4))
}

/** Reads the width and height from the 24-byte header of a PNG; null when the bytes are not a PNG. */
export const pngSize = (bytes: number[]) => {
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  if (!isPng || bytes.length < 24) return null
  const u32 = (at: number) => (((bytes[at] ?? 0) << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)) >>> 0
  return { width: u32(16), height: u32(20) }
}

/** Gives the terminal rows that a picture needs at `columns` cells wide, between 2 and 255. */
export const rowsFor = (columns: number, info: { width: number; height: number }) =>
  Math.max(2, Math.min(255, Math.round((columns * info.height) / info.width / 2)))

/** The most decoded picture bytes that the engine accepts in one drawing. It refuses the whole drawing above this. */
export const MAX_DRAWING_BYTES = 2 * 1024 * 1024

/** Tells whether the pictures fit in one drawing together. A picture that the terminal reads from a file counts as 0 bytes. */
export const fitsDrawing = (sources: ImageSrc[]) =>
  sources.reduce((sum, s) => sum + ('png' in s ? Math.ceil((s.png.length * 3) / 4) : 0), 0) <= MAX_DRAWING_BYTES

export type TypesetPart = ({ kind: 'image' } & NonNullable<PngInfo>) | { kind: 'block'; block: Block }
