import type { RenderChildren } from 'claude-code'

import type { GradeDimension, Grades, Health, RepoGrade, TestRun } from '../../../types'
import { gradeTone, scoreBar } from '../../../hooks/grades'
import { reviewedScope, scopeLook, switchedScope } from '../../../hooks/health'

export { reviewedScope }
import { ago, fit } from '../../model/format'
import type { Icons } from '../../ui/icons'
import { ACCENT, AMBER, CORAL, GREEN, MUTED, SEPARATOR } from '../../ui/palette'
import { hasRoomForFooter, rowButton, rowHover, tabStrip, type El, type PanelSpec } from '../../ui/panel'

// The Health block's drawing, one small function per part. No `$` here: the
// board passes the data and the callbacks (keys that send prompts, tabs).

type Finding = Health['findings'][number]

const TONE: Record<string, string> = { accent: ACCENT, green: GREEN, amber: AMBER, coral: CORAL, muted: MUTED }
export const toneOf = (grade: string | null | undefined) => TONE[gradeTone(grade)] ?? MUTED

const resultIn = (grades: Grades, path: string): RepoGrade | null => {
  const r = grades.byPath[path]
  return r !== undefined && 'dimensions' in r ? (r as RepoGrade) : null
}
const errorIn = (grades: Grades, path: string): string | null => {
  const r = grades.byPath[path]
  return r !== undefined && 'error' in r ? r.error : null
}
const overallIn = (grades: Grades, path: string) => resultIn(grades, path)?.overall?.grade ?? '—'

const tabOf = (grades: Grades) => (grades.repos.length > 1 ? grades.tab : (grades.repos[0]?.path ?? 'overview'))

// Not set up: the kit answered, but with no quality, architecture or security data, and no analyzer failed.
const isNotSetUp = (current: RepoGrade | null) =>
  current !== null && current.overall === null && current.notVerified.length === 0 && current.dimensions.every(d => d.missing === true || d.name === 'known issues')

/** The checks that the kit's grade says were not performed, each with its reason, and the key that runs them. */
export const notPerformedLine = (g: RepoGrade): string | null => {
  const names = g.overall?.notPerformed ?? []
  if (names.length === 0) return null
  const reasonOf = (name: string) => g.dimensions.find(d => d.name === name)?.reason ?? ''
  return `check not performed: ${names.map(n => `${n} (${reasonOf(n)})`).join(', ')}. h: rescan`
}

const overviewFacts = (grades: Grades) => {
  const overalls = grades.repos.map(r => overallIn(grades, r.path))
  const isStale = grades.repos.some(r => resultIn(grades, r.path)?.stale === true)
  return {
    headline: `${overalls.join(' / ') || 'not graded'}${isStale ? ' · stale' : ''}`,
    colour: isStale ? AMBER : toneOf([...overalls].sort().pop()),
    gradedAt: Math.min(...grades.repos.map(r => resultIn(grades, r.path)?.at ?? Infinity)),
    hasGrades: grades.repos.some(r => resultIn(grades, r.path) !== null),
  }
}

/** The worst dimensions that hold the grade down, by name: each one's row shows its grade, and the header is short of room. */
const limitNames = (current: RepoGrade | null): string[] =>
  (current?.overall?.limitedBy ?? []).map(limit => current?.dimensions.find(d => `${d.name} ${d.grade}` === limit)?.name ?? limit)

const repoFacts = (current: RepoGrade | null) => ({
  // The blockers, then the worst dimension when it holds the grade down: the kit names both.
  kitCaps: [...(current?.overall?.cappedBy ?? []), ...limitNames(current)],
  headline: `${current?.overall?.grade ?? 'not graded'}${current?.stale === true ? ' · stale' : ''}`,
  colour: current?.stale === true ? AMBER : toneOf(current?.overall?.grade),
  gradedAt: current?.at ?? Infinity,
  hasGrades: current !== null,
})

/** A text that may go into a prompt that the pane submits: no control character, so no line break (decision 10ef). */
const promptSafe = (text: string) => !/[\p{Cc}\u2028\u2029]/u.test(text)

/** Every fact the Health block shows, derived once from the stored grades and the last test run. */
export function healthModel(grades: Grades) {
  const isMulti = grades.repos.length > 1
  const tab = tabOf(grades)
  const isOverview = tab === 'overview'
  const current = isOverview ? null : resultIn(grades, tab)
  const isRootTab = !isOverview && (!isMulti || tab === grades.repos[0]?.path)
  // The kit grade caps itself at C for each blocker, failing tests included, and names them (grade.mjs `cappedBy`):
  // the pane shows the grade as the kit gives it (owner decision 2026-11-29).
  const base = isOverview ? { ...overviewFacts(grades), kitCaps: [] as string[] } : repoFacts(current)
  const facts = { ...base, cappedBy: base.kitCaps.length > 0 ? base.kitCaps.join(' · ') : (null as string | null) }
  const repoName = isOverview ? 'every repository of this workspace' : promptSafe(tab) ? tab : 'the repository of the selected tab'
  return { isMulti, tab, isOverview, current, notSetUp: isNotSetUp(current), isRootTab, repoName, ...facts }
}
export type HealthModel = ReturnType<typeof healthModel>

const DIM_ICON: Record<string, keyof Icons> = { quality: 'quality', architecture: 'architecture', security: 'security', 'known issues': 'issues' }
// A row: icon 2 + label + bar + " 100%" 5 + "  A+" 4. The label column leaves one space after "architecture".
export const LABEL_W = 13
const MARK_W = 2 // the cells of a grade code; a longer mark takes its cells from the bar
const ROW_FIXED = 2 + LABEL_W + 5 + 2 + MARK_W

/** The bar takes the rest of the panel's inner width, so the grades sit at the right edge; at least 8 cells. */
export const barCellsFor = (width: number) => Math.max(8, width - ROW_FIXED)

/** label, a thin bar in the grade's colour, the percent, the grade code; one Text, never wraps. */
export function dimensionRow(el: El, I: Icons, d: GradeDimension, i: number, barCells: number): RenderChildren {
  const { Text } = el
  const bar = scoreBar(d.score, barCells)
  const colour = toneOf(d.grade)
  const percent = d.score === null ? '  --' : `${String(d.score).padStart(3)}%`
  const icon = I[DIM_ICON[d.name] ?? 'quality']
  return (
    <Text key={`dim-${i}`} wrap="truncate-end">
      <Text color={d.score === null ? MUTED : colour}>{`${icon} `}</Text>
      <Text dimColor>{d.name.padEnd(LABEL_W)}</Text>
      <Text color={colour}>{bar.fill}</Text>
      <Text color={SEPARATOR}>{bar.track}</Text>
      <Text dimColor={d.score === null}>{` ${percent}`}</Text>
      <Text color={colour} weight="bold">{`  ${d.grade ?? '—'}`}</Text>
    </Text>
  )
}


const isRedRun = (t: TestRun | null) => t !== null && ((t.failed ?? 0) > 0 || t.failing === true)
const isOldRun = (t: TestRun) => t.state === 'stale' || (t.cut === true && t.exit !== 'ok')

/** Whether the code is green from runs of some tests only (D-20261201-dfbb). */
export const isPartial = (t: TestRun) => t.state === 'green' && t.coverage === 'partial'

/** The colour of the tests row: red on a failure, amber when the run does not stand for the whole of the code as it is now. */
export const testsColour = (t: TestRun | null) => (t === null ? MUTED : isRedRun(t) ? CORAL : isOldRun(t) || isPartial(t) ? AMBER : GREEN)

/** The mark of the tests row; a partial run has the word too. */
function testsMark(t: TestRun | null, I: Icons): string {
  if (t === null) return '—'
  if (isRedRun(t)) return I.error
  if (isOldRun(t)) return I.warn
  return isPartial(t) ? `${I.half} part` : I.ok
}

/** The cells that the mark of the tests row takes from the bar, so the other rows can give up the same cells. */
const markExtra = (t: TestRun | null, I: Icons) => Math.max(0, testsMark(t, I).length - MARK_W)

/**
 * The tests row: the last recorded test run (the kit grade's `tests`) as a pass share and a mark; `--` before any.
 * A run whose summary was cut shows `?`, red when a failure was still visible (D-20261129-29e5).
 */
export function testsRow(el: El, I: Icons, t: TestRun | null, barCells: number): RenderChildren {
  const { Text } = el
  const total = t === null || t.passed === null || t.failed === null ? 0 : t.passed + t.failed
  const score = t === null || total === 0 ? null : Math.floor(((t.passed ?? 0) / total) * 100)
  // Only the mark: a count next to the error icon read as "10" on screen; the header names the count.
  const mark = testsMark(t, I)
  const bar = scoreBar(score, barCells - markExtra(t, I))
  const colour = testsColour(t)
  const percent = t?.cut === true ? '   ?' : score === null ? '  --' : `${String(score).padStart(3)}%`
  return (
    <Text key="tests" wrap="truncate-end">
      <Text color={colour}>{`${I.gate} `}</Text>
      <Text dimColor>{'tests'.padEnd(LABEL_W)}</Text>
      <Text color={colour}>{bar.fill}</Text>
      <Text color={SEPARATOR}>{bar.track}</Text>
      <Text dimColor={score === null}>{` ${percent}`}</Text>
      <Text color={colour} weight="bold">{`  ${mark}`}</Text>
    </Text>
  )
}

/** The live line's text: the result of the last review; the range it covers is in the footer. */
export function liveText(health: Health, I: Pick<Icons, 'ok' | 'warn' | 'error'> & Partial<Icons>): string {
  const errors = health.findings.filter(f => f.level === 'error').length
  const n = health.findings.length
  const stale = health.stale ?? 0
  const staleText = `${stale} of ${health.files} changed files not reviewed. h: rescan`
  const more = stale > 0 ? ` · ${staleText}` : ''
  return {
    unknown: `${I.clock ?? ''} not reviewed yet`,
    running: `${I.running ?? ''} reviewing your changes`,
    clean: `${I.ok} no new issues`,
    stale: `${I.warn} stale: ${staleText}`,
    findings: (errors > 0 ? `${I.error} ${errors} blocking · ${n} new` : `${I.warn} ${n} new`) + more,
    'not-set-up': '',
    'not-verified': `${I.warn} not verified: ${health.notVerified.join('; ')}`,
    'no-shark': `${I.off ?? ''} shark is not loaded in this session`,
  }[health.status]
}

/** Whether the line is only "no new issues" above a list of queued ones: it reads as a contradiction (D-20261201-9585). */
const isHidden = (health: Health, queued: number) => health.status === 'clean' && queued > 0

/** The live line: new issues in the reviewed range, and up to 3 of them as buttons. */
export function liveLines(el: El, I: Icons, health: Health, width: number, onFix: (f: Finding) => () => void): RenderChildren {
  const { Box, Text, Button } = el
  const errors = health.findings.filter(f => f.level === 'error').length
  const text = liveText(health, I)
  if (text === '') return null
  const colour = health.status === 'findings' ? (errors > 0 ? CORAL : AMBER) : health.status === 'clean' ? GREEN : health.status === 'stale' ? AMBER : MUTED
  return (
    <Box key="live" flexDirection="column">
      <Text color={colour} wrap="truncate-end">{`${I.live} ${text}`}</Text>
      {health.findings.slice(0, MAX_FINDINGS).map((f, i) => (
        <Box key={`h-${i}`} flexDirection="row" hover={rowHover(`h-${i}`)}>
          <Text color={f.level === 'error' ? CORAL : AMBER}>{`  ${f.level === 'error' ? I.error : I.warn} `}</Text>
          {rowButton(el, { key: `fix-${i}`, scope: `h-${i}`, label: fit(`${f.file.split('/').pop() ?? f.file}:${f.line} ${f.message.replace(/`/g, '')}`, width - 6), onPress: onFix(f) })}
        </Box>
      ))}
    </Box>
  )
}

/** The workspace tab row: overview, then each repository; the open one inverse. */
export function tabRow(el: El, grades: Grades, tab: string): RenderChildren {
  const tabs = [{ id: 'overview', label: 'overview' }, ...grades.repos.map(r => ({ id: r.path, label: r.name }))]
  return tabStrip(el, 'tabs', tabs, tab)
}

/** Overview: one row of grades for each repository. */
export function overviewTable(el: El, grades: Grades): RenderChildren {
  const { Box, Text } = el
  const cell = (grade: string | null | undefined, key: string) => (
    <Text key={key} color={toneOf(grade)} weight="bold">{(grade ?? '—').padEnd(5)}</Text>
  )
  return (
    <Box key="overview" flexDirection="column">
      <Text dimColor>{`${'repo'.padEnd(12)} all  qual arch sec  issues`}</Text>
      {grades.repos.map(r => {
        const g = resultIn(grades, r.path)
        return (
          <Text key={`ov-${r.path}`} wrap="truncate-end">
            <Text>{`${r.name.padEnd(12).slice(0, 12)} `}</Text>
            {cell(g?.overall?.grade, 'all')}
            {(g?.dimensions ?? []).map(d => cell(d.grade, d.name))}
            {errorIn(grades, r.path) !== null ? <Text color={CORAL}> not graded</Text> : null}
          </Text>
        )
      })}
    </Box>
  )
}

/** What the grade does not cover: a check that was not performed, else an analyzer that failed. */
const unverifiedLine = (g: RepoGrade): string | null =>
  notPerformedLine(g) ?? (g.notVerified.length > 0 ? `not verified: ${g.notVerified.join('; ')}. h: rescan` : null)

const FRAME_ROWS = 4 // the frame, the header, the rule
const FOOTER_ROWS = 2 // a rule, the footer
const MAX_FINDINGS = 3 // new findings under the live line

/** The rows of the live line and its findings. */
const liveRows = (health: Health, queued: number) => (isHidden(health, queued) ? 0 : 1 + Math.min(MAX_FINDINGS, health.findings.length))

/** Words wrap, so a warning can take one row more than its length says. */
const warningRowsOf = (warning: string | null, width: number) =>
  warning === null ? 0 : warning.length + 2 <= width ? 1 : Math.ceil((warning.length + 2) / width) + 1

/** The rows that the area of a docked block of this height has left; none without a fixed height, or a graded repository. */
export function spareRows(m: HealthModel, health: Health, width: number, height: number | undefined, queued = 0): number {
  if (height === undefined || m.current === null || m.notSetUp || !m.isRootTab) return 0
  const warningRows = warningRowsOf(unverifiedLine(m.current), width)
  const live = liveRows(health, queued)
  const used = (m.isMulti ? 1 : 0) + m.current.dimensions.length + 1 + warningRows + live
  return Math.max(0, height - FRAME_ROWS - (hasRoomForFooter(height) ? FOOTER_ROWS : 0) - used)
}

/** The issues that fit in `rows`, below a title row; when some do not fit, the last row says how many. */
export function issueRows(items: string[], rows: number): { shown: string[]; more: number } {
  const room = Math.max(0, rows - 1)
  if (items.length <= room) return { shown: items, more: 0 }
  return room < 2 ? { shown: [], more: 0 } : { shown: items.slice(0, room - 1), more: items.length - room + 1 }
}

export const fixIssueLine = (text: string, file: string) => `Fix this known defect (${file}, Queue): ${text}`

/** The open known issues (the handoff Queue) in the rows that are left; each one is a button. */
export function issueLines(el: El, d: HealthData): RenderChildren {
  const { Box, Text, Button } = el
  const { shown, more } = issueRows(d.issues, spareRows(d.model, d.health, d.width, d.height, d.issues.length))
  if (shown.length === 0) return null
  return (
    <Box key="issues" flexDirection="column">
      <Text dimColor wrap="truncate-end">{`known defects · ${d.issues.length}`}</Text>
      {shown.map((text, i) => (
        <Box key={`issue-${i}`} flexDirection="row" hover={rowHover(`issue-${i}`)}>
          <Text color={AMBER}>{'  • '}</Text>
          {rowButton(el, { key: `fix-issue-${i}`, scope: `issue-${i}`, label: fit(text, d.width - 4), onPress: d.onFixIssue(text) })}
        </Box>
      ))}
      {more > 0 ? <Text dimColor>{`  ${more} more in the handoff file`}</Text> : null}
    </Box>
  )
}

/** One repository: its four dimensions, or one plain line when it is not set up or not graded yet. */
export function repoBody(el: El, I: Icons, m: HealthModel, grades: Grades, barCells: number): RenderChildren {
  const { Text } = el
  if (m.current === null) {
    const failed = errorIn(grades, m.tab) !== null
    return <Text key="state" dimColor wrap="truncate-end">{failed ? `${I.error} could not grade this repository` : `${I.running} grading…`}</Text>
  }
  if (m.notSetUp) {
    return (
      <Text key="state" wrap="truncate-end">
        <Text color={MUTED}>{`${I.off} `}</Text>
        <Text dimColor>Code health is not set up here.</Text>
      </Text>
    )
  }
  const unverified = unverifiedLine(m.current)
  const warning = unverified === null ? null : <Text key="unverified" color={AMBER} wrap="wrap">{`${I.warn} ${unverified}`}</Text>
  const lastRun = m.current.tests ?? null
  const tests = testsRow(el, I, lastRun, barCells)
  const sharedCells = barCells - markExtra(lastRun, I)
  return [...m.current.dimensions.map((d, i) => dimensionRow(el, I, d, i, sharedCells)), tests, warning]
}

export type HealthData = {
  model: HealthModel
  grades: Grades
  health: Health
  width: number
  issues: string[] // the handoff Queue of the session's repository
  height: number | undefined // the block's fixed height when docked
  onFix: (f: Finding) => () => void
  onFixIssue: (text: string) => () => void
  onDetails: () => void
  onSetUp: () => void
  onRescan: () => void
  onScope: () => void // `v`: session or live
  onTab: () => void
  onOverview: () => void
}

/** The area: tabs (workspace), then the overview or one repository, then the live line. */
function healthArea(el: El, I: Icons, d: HealthData): RenderChildren {
  const { Box } = el
  const m = d.model
  const barCells = barCellsFor(d.width)
  return (
    <Box flexDirection="column">
      {m.isMulti ? tabRow(el, d.grades, m.tab) : null}
      {m.isOverview ? overviewTable(el, d.grades) : repoBody(el, I, m, d.grades, barCells)}
      {m.isRootTab && !isHidden(d.health, d.issues.length) ? liveLines(el, I, d.health, d.width, d.onFix) : null}
      {issueLines(el, d)}
    </Box>
  )
}

/** The keys of the block: details or set up, rescan. */
function actionKeys(el: El, d: HealthData): RenderChildren {
  const { Box, Button } = el
  return (
    <Box key="actions" flexDirection="row" gap={1}>
      {d.model.notSetUp ? (
        <Button key="setup" hotkey="s" plain dimColor label="set up" onPress={d.onSetUp} />
      ) : (
        <Button key="details" hotkey="d" plain dimColor label="details" onPress={d.onDetails} />
      )}
      <Button key="rescan" hotkey="h" plain dimColor label="rescan" onPress={d.onRescan} />
    </Box>
  )
}

/** The age of the grade, or that one runs. */
function gradeAge(d: HealthData): string {
  const isGrading = d.grades.running !== null || d.grades.repos.some(r => resultIn(d.grades, r.path)?.running === true)
  return isGrading ? 'grading…' : Number.isFinite(d.model.gradedAt) ? ago(d.model.gradedAt) : 'not graded'
}

/** The header's right side: the tab keys (workspace) and `v`, which switches the range; in a block too short for a footer its keys and the age. */
function healthKeys(el: El, I: Icons, d: HealthData): RenderChildren {
  const { Box, Text, Button } = el
  const m = d.model
  const isShort = !hasRoomForFooter(d.height)
  return (
    <Box flexDirection="row" gap={1}>
      {m.isMulti ? <Button key="tab" hotkey="t" plain dimColor label="tab" onPress={d.onTab} /> : null}
      {m.isMulti ? <Button key="overview" hotkey="o" plain dimColor label="all" onPress={d.onOverview} /> : null}
      {isShort ? actionKeys(el, d) : null}
      {isShort && !m.notSetUp ? <Text dimColor>{`${I.clock} ${gradeAge(d)}`}</Text> : null}
      {isShort || m.notSetUp ? null : <Button key="scope" hotkey="v" plain dimColor label={switchedScope(d.health)} onPress={d.onScope} />}
    </Box>
  )
}

/** The footer: the range that the live line covers and the age of the grade (not before set up), and the block's keys. */
function healthFooter(el: El, I: Icons, d: HealthData): RenderChildren {
  const { Box, Text } = el
  const look = scopeLook(reviewedScope(d.health))
  return (
    <Box key="footer" flexDirection="row" justifyContent="space-between">
      {d.model.notSetUp ? <Text> </Text> : (
        <Text wrap="truncate-end">
          <Text color={ACCENT}>{`${I[look.icon]} ${look.name}`}</Text>
          <Text dimColor>{` · ${gradeAge(d)}`}</Text>
        </Text>
      )}
      {actionKeys(el, d)}
    </Box>
  )
}

export function healthPanel(el: El, I: Icons, d: HealthData): PanelSpec {
  const m = d.model
  return {
    key: 'health',
    icon: I.health,
    title: 'CODE HEALTH',
    status: m.notSetUp ? { text: 'not set up', colour: MUTED } : { text: m.cappedBy === null ? m.headline : `${m.headline} · ${m.cappedBy}`, colour: m.colour },
    colour: m.colour,
    hasContent: m.hasGrades && !m.notSetUp,
    keys: healthKeys(el, I, d),
    area: healthArea(el, I, d),
    footer: healthFooter(el, I, d),
  }
}
