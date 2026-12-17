/**
 * Keeps the board current when git changes outside the session. At session start the mod asks Claude Code to watch
 * git's HEAD (a branch switch), its reflog (a commit, a reset, a merge) and the remote-tracking refs (a push, a fetch).
 * A burst of changes refreshes the open board one time. The index is not watched: a `git status` of the refresh can
 * rewrite it, which would start the refresh again.
 */
import { refreshBoardIfOpen } from './open'
import type { EngineInterface as Engine, On } from 'claude-code'

export const GIT_SETTLE_MS = 300

let watched: string[] = []
let settle: { cancel(): void } | undefined

/** The absolute paths to watch, or none outside a git repository. */
async function gitPaths($: Engine): Promise<string[]> {
  const ran = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd: await $.session.root() })
  const [gitDir, commonDir] = ran.stdout.split('\n').map(line => line.trim())
  if (ran.exitCode !== 0 || !gitDir || !commonDir) return []
  return [`${gitDir}/HEAD`, `${gitDir}/logs/HEAD`, `${commonDir}/refs/remotes`]
}

const isWatched = (path: string) => watched.some(w => path === w || path.startsWith(`${w}/`))

/** Registers the git watch: the paths at session start, and the refresh on a change. */
export function registerGitWatch(on: On) {
  on('classic.SessionStart', async ($, e, next) => {
    const done = await next(e)
    try {
      watched = await gitPaths($)
    } catch (error) {
      $.ui.log(`shark-overdrive: git watch not set: ${String(error)}`, { to: 'debug' })
      return done
    }
    return watched.length > 0 ? { ...done, watchPaths: [...(done.watchPaths ?? []), ...watched] } : done
  })

  on('classic.FileChanged', async ($, e, next) => {
    if (isWatched(e.file_path)) {
      settle?.cancel()
      settle = $.clock.after(GIT_SETTLE_MS, () => void refreshBoardIfOpen($))
    }
    return next(e)
  })
}
