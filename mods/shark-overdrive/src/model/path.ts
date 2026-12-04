function normal(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

/**
 * Resolves the argument of `/shark-read` to an absolute path.
 *
 * @param arg - A file mention, with or without `@` or quotes. Example: `@docs/spec.md`.
 * @param cwd - The directory that a relative path starts from.
 * @example
 * ```ts
 * docPath('@docs/spec.md', '/work') // '/work/docs/spec.md'
 * ```
 */
export function docPath(arg: string, cwd: string): string {
  const bare = arg.trim().replace(/^@/, '').replace(/^(["'])(.*)\1$/, '$2')
  return normal(bare.startsWith('/') ? bare : `${cwd}/${bare}`)
}

/** Tells whether the reader opens `path`: only `.md` and `.markdown` files. */
export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path.trim().replace(/["']$/, ''))
