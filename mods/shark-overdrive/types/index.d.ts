// The values shark-overdrive keeps in $.state: they outlive a hot reload of
// the module, for the rest of the session.

// An open entry of the kit's decisions store (.shark/decisions.jsonl): a question, or a default for the owner to confirm.
export type Question = { id: string; text: string; isDefault: boolean; recommend?: string }

// An open item of the kit's task store, as `health.mjs handoff --json` gives it (D-20261216-56cc).
export type TaskItem = { id: string; text: string; started: boolean }
export type TaskItems = { next: TaskItem[]; queue: TaskItem[]; backlog: TaskItem[] }

export type Board = {
  questions: Question[]
  next: string[]
  queue: number
  queued?: string[] // the Queue items; none in a board stored before 2026-11-30
  backlog?: string[] // the handoff Backlog; none in a board stored before 2026-12-01 or from an older kit
  items?: TaskItems // the task store items with ids; none from a handoff file, an older kit or a board stored before 2026-12-16
  handoffPath: string | null
  branch: string | null
  changed: number | null
  kitUnsupported?: boolean // the kit refused a command that the pane needs; none in a board stored before 2026-12-02
  ship?: Ship | null // the kit's ship answer (health.mjs handoff --json); none from an older kit or a board stored before 2026-12-04
}

// The release state that the kit computes (T-20261202-5970): shipped, shippable, or not ready with its first factor.
// One factor of a release that is not ready; `count` is there for a factor of items (missing features, known defects).
export type ShipFactor = { id: string; text: string; count?: number }
// The commits that the remote branch lacks (`ahead`) and that the branch lacks (`behind`); none from an older kit.
export type ShipSync = { ahead: number; behind: number }
// A multi-repo workspace answers `multi-repo` with the repository names: each repository has its own answer.
export type Ship =
  | { state: 'shipped' | 'shippable' | 'not-ready' | 'not-pushed' | 'not-pulled'; shipped: string; next: string | null; sync?: ShipSync; factors: ShipFactor[]; firstFactor: ShipFactor | null }
  | { state: 'multi-repo'; repositories: string[] }


// The last test run that the kit recorded (hooks/test-results.mjs), as `health.mjs grade` gives it.
// passed and failed are null when the summary was cut (`cut`); `failing` says a failure marker was still there.
// `coverage` is there only for the state green, and not from an older kit (D-20261201-dfbb).
// `verdict` is the kit's one reading of the run (`red` over `old` over `partial`), none from an older kit.
export type TestRun = { command: string; passed: number | null; failed: number | null; at: number; ms?: number; cut?: boolean; failing?: boolean; exit?: 'ok' | 'failed'; state: 'green' | 'red' | 'stale' | 'none'; coverage?: 'whole' | 'partial'; verdict?: 'red' | 'old' | 'partial' | 'green' }

// Tool calls per 10-second bucket: bucket number (epoch ms / 10 000) -> count.
export type Activity = Record<string, number>

// One new code-health finding, as `health.mjs diff --json` reports it.
export type HealthFinding = { ruleId: string; level: 'error' | 'warning' | 'note'; file: string; line: number; message: string }

// The code-health review of the working tree against HEAD (shark:code-health).
export type Health = {
  status: 'unknown' | 'running' | 'clean' | 'findings' | 'stale' | 'not-set-up' | 'not-verified' | 'no-shark' | 'unsupported-kit'
  findings: HealthFinding[]
  notVerified: string[]
  files: number // the changed files in the range
  stale?: number // those not reviewed since their last edit, as the kit computes it (`health.mjs review --status`)
  at: number | null // when the pane asked last (epoch ms)
  tree: string // the `git status --porcelain` text it reviewed
  scope?: 'session' | 'live' // the range the user picked (`v`); none before 2026-11-29 means session
  base?: string | null // the session's review base it used; null: the uncommitted changes only
}

// `health.mjs grade --json` (the kit's grade rule), for one repository.
export type GradeDimension = { name: string; score: number | null; grade: string | null; reason: string; missing?: boolean }
export type RepoGrade = {
  // cappedBy: the blockers that cap the kit's grade at C (grade.mjs, since 2026-11-29); notPerformed: the dimensions
  // whose check did not run (D-20261130-e1c0); limitedBy: the worst dimensions, when they hold the grade down;
  // limitedByNames: the names of those dimensions, from the kit (none from an older kit)
  overall: { score: number; grade: string; cappedBy?: string[]; limitedBy?: string[]; limitedByNames?: string[]; notPerformed?: string[] } | null
  dimensions: GradeDimension[]
  at: number
  stale?: boolean // something changed since this grade (`grade --cached`)
  running?: boolean // the kit grades this repository now (`grade --cached`)
  runningSince?: number | null // the start of that run (epoch ms)
  skip?: 'off' | 'no-git' | 'never-graded' | 'running' | 'current' | null // why the kit starts no grade now
  notVerified: string[]
  tests?: TestRun // the last recorded test run; failing tests are in overall.cappedBy
}

// The project file's facts, as `health.mjs project --json` gives them.
// `gradeRepos` is the repositories to grade, as the kit decides them.
export type ProjectInfo = { root: string; repositories: Repo[]; gradeRepos: Repo[]; commands: Record<string, string[]> }

// The kit's absolute paths, as `health.mjs paths --json` gives them.
export type KitPaths = { reviewHook: string; decisionsScript: string; testsFile: string; operatorDir: string }

// The repositories the Health block grades: one, or the workspace's `## Repositories`.
export type Repo = { name: string; path: string }
export type Grades = {
  repos: Repo[]
  byPath: Record<string, RepoGrade | { error: string; at: number }>
  running: string | null // the path being graded now
  tab: string // 'overview' or a repository path
}

// The document reader: the files placed in the transcript, by row id, and the
// one the review band works on.
export type Reading = {
  docs: Record<string, { path: string; source: string; file?: string; parts?: number }> // path: as typed; file: absolute (readings before 2026-11-29 have none); parts: the transcript rows it takes, absent for one
  active: string | null // the row id of the open document
  selected: number // the section the band points at
}

export type Lane = {
  type: string
  goal: string
  startedAt: number
  endedAt?: number
  status: 'running' | 'completed' | 'failed' | 'stopped'
  id?: string // the agent's id; none before the spawn answer, and in a row stored before 2026-12-02
  token?: string // names the row until the spawn answer gives the id
}

// The status of the music player, version 1: what `player.mjs status --json` prints. The daemon owns each field.
export type MusicErrorCode = 'no-backend' | 'playlist-unreadable' | 'playlist-empty' | 'playlist-too-large' | 'network' | 'track-failed' | 'cache-failed'
export type MusicStatus = {
  v: 1
  state: 'idle' | 'playing' | 'paused'
  sessions: number // live PIDs in the table
  source: { id: string; kind: 'lofijazz' | 'playlist'; title: string; tracks: number }
  track: {
    index: number // 0-based, in the playlist order (not the shuffle order)
    title: string
    artist: string | null // the part before the first " - " of the #EXTINF title, else null
    durationSec: number | null // integer; null for live or unknown
    positionSec: number // integer, floor of the audio clock
    isLive: boolean
  } | null
  volume: number // integer 0..100
  shuffle: boolean
  credit: { text: string; url: string; licenceUrl: string } | null
  art: { png: string; rgba: string; album: string } | null // rgba: a file of 8 x 8 x 4 bytes that the pane reads (playerArtPixels)
  error: { code: MusicErrorCode; text: string } | null
}

// Away mode, as the kit's `away.mjs` gives it (`status --json`, `context --json`) and takes it (`log`).
export type AwayVerdict = 'allow' | 'deny' | 'reconsider' | 'escalate' | 'hard-deny'
export type AwayCounts = Record<AwayVerdict | 'queued', number>
export type AwayStatus = { on: boolean; since?: string; until?: string; notice?: string; counts: AwayCounts }
export type AwayContext = { ownerRules: string; invariants: string; places: string[]; allow?: string[] }
export type AwayLogEntry = { at: string; period: string; agentId?: string; tool: string; input: string; verdict: Exclude<AwayVerdict, 'hard-deny'>; queued: boolean; reason: string; by: 'judge' | 'owner' }

// What the Slack feature keeps: the requests in work, the request of each work agent (so an escalation goes to its thread), and the question text of each escalation that asked one.
export type SlackState = { requests: string[]; agents: Record<string, string>; questions: Record<string, string> }

// The build of the channel folder that the Slack channel server started from; null when it was not read.
export type SlackServer = { build: string | null }

declare module 'claude-code' {
  interface PluginState {
    'shark-overdrive': {
      board: Shaped<Board>
      lanes: Shaped<Lane[]>
      activity: Shaped<Activity>
      health: Shaped<Health>
      grades: Shaped<Grades>
      reading: Shaped<Reading>
      slack: Shaped<SlackState>
      'slack-server': Shaped<SlackServer>
      standby: { standby: boolean; since: string }
    }
  }
}
