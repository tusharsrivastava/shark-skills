import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

/** Reads the branch, the changed-file count and the porcelain text of the work tree, or null when git fails. */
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
