/** Rules of the grades: which repositories to grade, when to read again, and the look of a score. */
import type { Grades, ProjectInfo, Repo } from '../../types'

export const EMPTY_GRADES: Grades = { repos: [], byPath: {}, running: null, tab: 'overview' }

/** Gives the repositories to grade: the workspace's, else the session's own root. */
export const reposOf = (info: ProjectInfo | null, root: string): Repo[] =>
  info !== null && info.repositories.length > 0 ? info.repositories : [{ name: root.split('/').pop() ?? 'repository', path: root }]

const KIT_HOOK_START_READS = 2
const FOLLOW_MAX_READS = 60

/** Tells whether the pane reads the last grade again: one is stale, and the kit grades it or can still start to. */
export const followsGrade = (grades: Grades, reads: number): boolean =>
  reads < FOLLOW_MAX_READS &&
  grades.repos.some(r => {
    const g = grades.byPath[r.path]
    return g !== undefined && 'stale' in g && g.stale === true && (g.running === true || reads < KIT_HOOK_START_READS)
  })

/** Gives the tone name of a grade: A accent, B green, C amber, D and F coral, none muted. */
export const gradeTone = (grade: string | null | undefined) => {
  const letter = (grade ?? '')[0]
  return letter === 'A' ? 'accent' : letter === 'B' ? 'green' : letter === 'C' ? 'amber' : letter === undefined || letter === '' ? 'muted' : 'coral'
}

/** Gives the fill and the track of a bar of `cells` cells for a score from 0 to 100, and a whole track without a score. */
export const scoreBar = (score: number | null, cells: number) => {
  if (score === null) return { fill: '', track: '·'.repeat(cells) }
  const filled = Math.round((Math.max(0, Math.min(100, score)) / 100) * cells)
  return { fill: '━'.repeat(filled), track: '·'.repeat(cells - filled) }
}
