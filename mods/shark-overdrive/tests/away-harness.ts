import { mock } from 'claude-code/testing'

/** What the away tests share: a fake `away.mjs` behind `$.process.run`, a fake judge model, and the session facts the judge reads. */
type Use = Parameters<typeof mock.clock>[0]

export const AWAY_SCRIPT = '/kit/skills/operator/scripts/away.mjs'
export const SINCE = '2026-12-10T20:00:00.000Z'
export const COUNTS = { allow: 2, deny: 1, reconsider: 0, 'hard-deny': 3, queued: 1 }
/** What `away.mjs off --json` gives in the fake kit, without its digest. */
export const OFF_REPORT = { since: SINCE, endedAt: '2026-12-10T22:00:00.000Z', counts: { ...COUNTS, escalate: 0 }, queued: [{ at: SINCE, tool: 'Bash', input: 'git push', reason: 'Away mode is on: push waits.' }], escalated: [] }
export const CONTEXT = { ownerRules: 'OWNER-RULES-TEXT', invariants: 'INVARIANTS-TEXT', places: ['/w', '/tmp/scratch'], allow: ['git push origin scratch-*'] }
export const SCRATCH_RM = { tool: 'Bash', command: 'rm -rf /tmp/scratch/x' } as const

type Message = { role: 'user' | 'assistant'; text: string; toolUses: never[] }
type Reply = { isAnswered: true; text: string } | { isAnswered: false; reason: string }

export const say = (verdict: string, reason: string): Reply => ({ isAnswered: true, text: JSON.stringify({ verdict, reason }) })

export type Fake = ReturnType<typeof away>

/**
 * Fakes the kit's `away.mjs`, the judge model and the transcript beneath the mod.
 * `judge` answers each model call in turn; `isOn` is the away state the kit reports; `core` is the verdict beneath the mod.
 */
export function away(on: Use, judge: (n: number) => Reply, isOn = true, core: 'ask' | 'allow' | 'deny' = 'ask') {
  const state = { isOn, isOldKit: false, notice: '' }
  const runs: { args: string[]; session?: string; stdin?: string }[] = []
  const entries: Record<string, unknown>[] = []
  const prompts: string[] = []
  const models: string[] = []
  const systems: string[] = []
  const messages: { main: Message[]; byAgent: Record<string, Message[]> } = { main: [], byAgent: {} }
  const asked: (string | undefined)[] = []
  const notices: string[] = []
  const runIds: (string | undefined)[] = []
  const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

  mock.clock(on)
  on('env.get', () => ({ value: '/h' }) as never)
  on('fs.list', () => ({ value: [{ name: 'shark', kind: 'dir' }] }) as never)
  on('fs.exists', () => ({ value: true }))
  on('fs.read', () => ({ value: '/kit' }) as never)
  on('session.root', () => ({ value: '/w' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, percent: 5 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }) as never)
  on('ui.log', (_, e) => { notices.push(e.text); return { value: undefined } })
  on('process.hookEnv', () => ({ value: {} }))
  const awayReplies: Record<string, (stdin?: string, args?: string[]) => string> = {
    status: () => JSON.stringify(state.isOn ? { on: true, since: SINCE, counts: COUNTS } : { on: false, counts: COUNTS }),
    context: () => JSON.stringify(CONTEXT),
    log: stdin => (entries.push(JSON.parse(stdin ?? '{}') as Record<string, unknown>), ''),
    on: () => ((state.isOn = true), JSON.stringify({ on: true, since: SINCE, ...(state.notice === '' ? {} : { notice: state.notice }) })),
    off: (_stdin, args = []) => ((state.isOn = false), args.includes('--json') && !state.isOldKit ? JSON.stringify({ ...OFF_REPORT, digest: '# Away mode digest\n\nallow 2' }) : '# Away mode digest\n\nallow 2'),
  }
  on('process.run', (_, e) => {
    if (e.argv[1] !== AWAY_SCRIPT) return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    const all = e.argv.slice(2)
    const at = all.indexOf('--session')
    const args = at === -1 ? all : all.slice(0, at)
    runs.push({ args, session: at === -1 ? undefined : all[at + 1], stdin: e.init?.stdin })
    const reply = awayReplies[args[0] ?? '']
    return ok(reply ? reply(e.init?.stdin, args) : '')
  })
  on('session.messages', (_, e) => {
    const agentId = (e as { agentId?: string }).agentId
    asked.push(agentId)
    return { value: agentId === undefined ? messages.main : (messages.byAgent[agentId] ?? []) } as never
  })
  on('model.complete', (_, e) => {
    const request = e as unknown as { model: string; prompt: string; system?: string }
    models.push(request.model)
    systems.push(String(request.system ?? ''))
    prompts.push(String(request.prompt))
    return { value: judge(prompts.length) } as never
  })
  on('tool.check', () => ({ decision: core }))
  on('tool.run', (_, e) => { runIds.push(e.tool_use_id); return ({ result: { ok: true }, ref: 'r', text: 'ran' }) as never })
  return { state, runs, entries, prompts, models, systems, messages, asked, notices, runIds }
}
