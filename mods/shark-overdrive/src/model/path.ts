// The file that `/shark-read <arg>` opens. The argument is what the prompt gave:
// often a file mention (`@path`, relative to the session's directory), maybe in quotes.

/** Removes `.` and folds `..` in an absolute path. */
function normal(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** The absolute path of `arg`: without a mention's `@` or quotes; a relative path is read from `cwd`. */
export function docPath(arg: string, cwd: string): string {
  const bare = arg.trim().replace(/^@/, '').replace(/^(["'])(.*)\1$/, '$2')
  return normal(bare.startsWith('/') ? bare : `${cwd}/${bare}`)
}

/** Whether the reader opens `path`: Markdown files only. */
export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path.trim().replace(/["']$/, ''))
