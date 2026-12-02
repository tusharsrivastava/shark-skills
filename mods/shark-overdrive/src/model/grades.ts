import type { Grades, ProjectInfo, Repo } from '../../types'
export const EMPTY_GRADES: Grades = { repos: [], byPath: {}, running: null, tab: 'overview' }

// The repositories to grade: the workspace's (the kit reads the project file), else the session's own root.
export const reposOf = (info: ProjectInfo | null, root: string): Repo[] =>
  info !== null && info.repositories.length > 0 ? info.repositories : [{ name: root.split('/').pop() ?? 'repository', path: root }]

export const FOLLOW_START = 2 // reads in which the kit's hook can still start its run
export const FOLLOW_MAX = 60 // 5 minutes

/** Whether the pane reads the last grade again: one is stale, and the kit grades it (or can still start to). */
export const followsGrade = (grades: Grades, reads: number): boolean =>
  reads < FOLLOW_MAX &&
  grades.repos.some(r => {
    const g = grades.byPath[r.path]
    return g !== undefined && 'stale' in g && g.stale === true && (g.running === true || reads < FOLLOW_START)
  })

// Grade colours by band: A teal, B green, C amber, D and F coral.
export const gradeTone = (grade: string | null | undefined) => {
  const letter = (grade ?? '')[0]
  return letter === 'A' ? 'accent' : letter === 'B' ? 'green' : letter === 'C' ? 'amber' : letter === undefined || letter === '' ? 'muted' : 'coral'
}

// A thin line bar for a 0-100 score: a heavy line for the fill, a dotted track
// for the rest. No score: the whole track.
export const scoreBar = (score: number | null, cells: number) => {
  if (score === null) return { fill: '', track: '·'.repeat(cells) }
  const filled = Math.round((Math.max(0, Math.min(100, score)) / 100) * cells)
  return { fill: '━'.repeat(filled), track: '·'.repeat(cells - filled) }
}
