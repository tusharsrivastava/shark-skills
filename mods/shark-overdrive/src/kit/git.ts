import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

// Branch and changed-file count, or null when git fails. A failure goes to the
// debug log; the caller keeps the last good values (git fails at times outside
// a command, cause not found yet).
export async function gitFacts($: Engine) {
  try {
    const root = await $.session.root()
    const branch = await $.process.run(['git', 'branch', '--show-current'], { cwd: root })
    const status = await $.process.run(['git', 'status', '--porcelain'], { cwd: root })
    if (branch.exitCode === 0 && status.exitCode === 0) {
      return {
        branch: branch.stdout.trim() || '(detached)',
        changed: status.stdout.split('\n').filter(l => l.trim() !== '').length,
        tree: status.stdout,
      }
    }
    $.ui.log(`shark-overdrive: git exit ${branch.exitCode}/${status.exitCode}: ${(branch.stderr || status.stderr).slice(0, 200)}`, { to: 'debug' })
  } catch (error) {
    $.ui.log(`shark-overdrive: git not run: ${String(error)}`, { to: 'debug' })
  }
  return null
}
