/** Rules of the grades: when to read again, and the look of a score. */
import type { Grades, Repo, RepoGrade } from '../../types'

export const EMPTY_GRADES: Grades = { repos: [], byPath: {}, running: null, tab: 'overview' }

/** Gives the session's own root as the one repository to grade, for a session where the kit gives no project facts. */
export const rootRepos = (root: string): Repo[] => [{ name: root.split('/').pop() ?? 'repository', path: root }]

/** The grade answer of `health.mjs state --json`: the last grade and the facts of a run. */
export type GradeAnswer = { grade: RepoGrade | null; running: boolean; since: number | null; skip: RepoGrade['skip'] }

/** Gives the last grade with the run facts of the state answer, or undefined when the repository has no grade. */
export const gradeFromState = (answer: GradeAnswer | undefined): RepoGrade | undefined =>
  answer?.grade ? { ...answer.grade, running: answer.running, runningSince: answer.since, skip: answer.skip } : undefined

const KIT_HOOK_START_READS = 2

const resultOf = (grades: Grades, path: string) => grades.byPath[path]
const isStaleResult = (g: Grades['byPath'][string] | undefined): g is RepoGrade => g !== undefined && 'stale' in g && g.stale === true

/** Tells whether the pane reads the last grade again: the kit grades now (as long as it runs), or a stale grade waits for the kit's hook to start one. */
export const followsGrade = (grades: Grades, reads: number): boolean =>
  grades.repos.some(r => {
    const g = resultOf(grades, r.path)
    return isStaleResult(g) && (g.running === true || reads < KIT_HOOK_START_READS)
  })

/** Tells whether the pane asks the kit for a grade once: a grade is stale, no grade runs, the kit's own start rule is not what holds it back, and the hook had its reads. */
export const asksForGrade = (grades: Grades, reads: number): string[] =>
  reads !== KIT_HOOK_START_READS
    ? []
    : grades.repos.filter(r => {
        const g = resultOf(grades, r.path)
        return isStaleResult(g) && g.running !== true && g.skip !== 'off' && g.skip !== 'no-git'
      }).map(r => r.path)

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
