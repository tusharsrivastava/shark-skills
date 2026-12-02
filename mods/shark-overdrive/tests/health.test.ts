import { describe, expect, test } from 'claude-code/testing'

import { healthFrom, reviewArgv, nextScope, reviewHookOf, scopeLook, switchedScope } from '../src/model/health'
import { liveText } from '../src/views/board/health'
import { reviewedScope } from '../src/model/health'

// What the Health block makes of each answer of `health.mjs diff --json`.

describe('healthFrom', () => {
  test('exit 3: the analyze rows are missing, so the block says not set up', async () => {
    const h = healthFrom(3, '{"code":3,"notVerified":["analyze:file and analyze:diff rows missing"],"findings":[],"text":"","status":"not-set-up"}', 'M a.ts', 1)
    expect(h.status).toBe('not-set-up')
    expect(h.tree).toBe('M a.ts')
  })

  test('new findings keep rule, level, file, line and message', async () => {
    const out = JSON.stringify({
      status: 'findings',
      code: 1,
      findings: [{ tool: 'lizard', ruleId: 'cx-ccn', level: 'error', file: 'src/a.ts', line: 12, message: '`f` ccn 23 (budget 10).', fp: 'x' }],
      notVerified: [],
      files: ['src/a.ts'],
    })
    const h = healthFrom(1, out, '', 2)
    expect(h.status).toBe('findings')
    expect(h.findings).toEqual([{ ruleId: 'cx-ccn', level: 'error', file: 'src/a.ts', line: 12, message: '`f` ccn 23 (budget 10).' }])
    expect(h.files).toBe(1)
  })

  test('no findings and nothing unverified is clean; unverified items are not clean', async () => {
    expect(healthFrom(0, '{"code":0,"status":"clean","findings":[],"notVerified":[],"files":["a.ts","b.ts"]}', '', 3).status).toBe('clean')
    expect(healthFrom(0, '{"code":0,"status":"not-verified","findings":[],"notVerified":["opengrep timed out"]}', '', 3).status).toBe('not-verified')
  })

  test('output that is not JSON is not verified, with the exit code', async () => {
    const h = healthFrom(4, 'Traceback …', '', 4)
    expect(h.status).toBe('not-verified')
    expect(h.notVerified[0]).toContain('exit 4')
  })
})

describe('review scope', () => {
  // Seen 2026-11-29: after a commit the block said "no new issues" while the stop review (since the session start)
  // reported 6. The block now reviews the session by default; `v` switches to the uncommitted changes only.
  test('session: the diff from the review base of the session start', async () => {
    expect(reviewArgv('/k/health.mjs', 'session', 'abc123', true)).toEqual(['node', '/k/health.mjs', 'review', '--json', '--base', 'abc123'])
    // Without the rescan key the pane never runs an analyzer: it asks what is stale.
    expect(reviewArgv('/k/health.mjs', 'session', 'abc123', false)).toEqual(['node', '/k/health.mjs', 'review', '--json', '--status', '--base', 'abc123'])
  })

  test('live, or a session with no recorded base: the uncommitted changes only', async () => {
    expect(reviewArgv('/k/health.mjs', 'live', 'abc123', true)).toEqual(['node', '/k/health.mjs', 'review', '--json'])
    expect(reviewArgv('/k/health.mjs', 'session', null, true)).toEqual(['node', '/k/health.mjs', 'review', '--json'])
  })

  test('the review hook sits next to the health script in the kit', async () => {
    expect(reviewHookOf('/k/skills/code-health/scripts/health.mjs')).toBe('/k/hooks/health-review.mjs')
  })

  test('each scope has its name in the footer, with its own icon (no words: owner, 2026-11-30)', async () => {
    expect(scopeLook('session')).toEqual({ icon: 'since', name: 'session' })
    expect(scopeLook('live')).toEqual({ icon: 'live', name: 'live' })
    expect(nextScope('session')).toBe('live')
    expect(nextScope('live')).toBe('session')
  })
})

describe('reviewedScope', () => {
  test('session words only when the review had the session base', async () => {
    const h = { status: 'clean' as const, findings: [], notVerified: [], files: 0, at: 1, tree: '' }
    expect(reviewedScope({ ...h, scope: 'session', base: 'abc123' })).toBe('session')
    expect(reviewedScope({ ...h, scope: 'session', base: null })).toBe('live')
    expect(reviewedScope({ ...h, scope: 'live', base: null })).toBe('live')
  })
})

describe('liveText', () => {
  // 2026-11-29: the range moved to the footer, so the live line says only the result and is not cut at 46 columns.
  test('the result only: clean, new, blocking', async () => {
    const h = { status: 'clean' as const, findings: [], notVerified: [], files: 0, at: 1, tree: '' }
    const f = (level: 'error' | 'warning') => ({ ruleId: 'r', level, file: 'a.ts', line: 1, message: 'm' })
    expect(liveText({ ...h }, { ok: '✓', warn: '!', error: 'x' })).toBe('✓ no new issues')
    expect(liveText({ ...h, status: 'findings', findings: [f('warning'), f('warning')] }, { ok: '✓', warn: '!', error: 'x' })).toBe('! 2 new')
    expect(liveText({ ...h, status: 'findings', findings: [f('error'), f('warning')] }, { ok: '✓', warn: '!', error: 'x' })).toBe('x 1 blocking · 2 new')
  })
})

describe('a clean tree after the scope change', () => {
  // Seen 2026-11-29: with no uncommitted changes the block showed "live" and offered "v: live". The state kept from
  // before the scope change has no base; the tree did not change, so the review never ran again; and the key was
  // named from the picked scope (session), not the shown one (live).
  const h = { status: 'clean' as const, findings: [], notVerified: [], files: 0, at: 1, tree: '' }

  test('v offers the scope that is not shown', async () => {
    expect(switchedScope({ ...h })).toBe('session')
    expect(switchedScope({ ...h, scope: 'session', base: 'abc123' })).toBe('live')
    expect(switchedScope({ ...h, scope: 'live', base: null })).toBe('session')
  })
})

// The stop and the pane do not run the review by themselves (owner, 2026-11-30): they say what is stale.
describe('stale reviews', () => {
  const out = (stale: string[], findings: unknown[] = []) => JSON.stringify({ code: findings.length > 0 ? 1 : 0, status: findings.length > 0 ? 'findings' : stale.length > 0 ? 'stale' : 'clean', findings, notVerified: [], files: ['a.ts', 'b.ts'], review: { base: 'x', stale } })
  const icons = { ok: 'ok', warn: '!', error: 'x' }
  const finding = { ruleId: 'cx-ccn', level: 'warning', file: 'a.ts', line: 1, message: 'm' }

  test('a file that is not reviewed is never "no new issues"', async () => {
    const h = healthFrom(0, out(['a.ts']), '', 1)
    expect([h.status, h.stale]).toEqual(['stale', 1])
    expect(liveText(h, icons)).toBe('! stale: 1 of 2 changed files not reviewed. h: rescan')
  })

  test('open findings stay visible next to the stale count', async () => {
    const h = healthFrom(1, out(['b.ts'], [finding]), '', 1)
    expect(h.status).toBe('findings')
    expect(liveText(h, icons)).toBe('! 1 new · 1 of 2 changed files not reviewed. h: rescan')
  })

  test('all reviewed, nothing open: clean', async () => {
    expect(liveText(healthFrom(0, out([]), '', 1), icons)).toBe('ok no new issues')
  })
})
