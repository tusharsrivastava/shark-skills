import { describe, expect, test } from 'claude-code/testing'

import { diffArgv, healthFrom, isCurrent, nextScope, reviewHookOf, scopeLook, switchedScope } from '../hooks/health'
import { liveText, reviewedScope } from '../hooks/health-view'

// What the Health block makes of each answer of `health.mjs diff --json`.

describe('healthFrom', () => {
  test('exit 3: the analyze rows are missing, so the block says not set up', async () => {
    const h = healthFrom(3, '{"code":3,"notVerified":["analyze:file and analyze:diff rows missing"],"findings":[],"text":""}', 'M a.ts', 1)
    expect(h.status).toBe('not-set-up')
    expect(h.tree).toBe('M a.ts')
  })

  test('new findings keep rule, level, file, line and message', async () => {
    const out = JSON.stringify({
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
    expect(healthFrom(0, '{"code":0,"findings":[],"notVerified":[],"files":["a.ts","b.ts"]}', '', 3).status).toBe('clean')
    expect(healthFrom(0, '{"code":0,"findings":[],"notVerified":["opengrep timed out"]}', '', 3).status).toBe('not-verified')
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
    expect(diffArgv('/k/health.mjs', 'session', 'abc123')).toEqual(['node', '/k/health.mjs', 'diff', '--json', '--base', 'abc123'])
  })

  test('live, or a session with no recorded base: the uncommitted changes only', async () => {
    expect(diffArgv('/k/health.mjs', 'live', 'abc123')).toEqual(['node', '/k/health.mjs', 'diff', '--json'])
    expect(diffArgv('/k/health.mjs', 'session', null)).toEqual(['node', '/k/health.mjs', 'diff', '--json'])
  })

  test('the review hook sits next to the health script in the kit', async () => {
    expect(reviewHookOf('/k/skills/code-health/scripts/health.mjs')).toBe('/k/hooks/health-review.mjs')
  })

  test('each scope names its range in the footer, with its own icon', async () => {
    expect(scopeLook('session')).toEqual({ icon: 'since', name: 'session', words: 'since the session start' })
    expect(scopeLook('live')).toEqual({ icon: 'live', name: 'live', words: 'uncommitted only' })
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

  test('a review kept from before the scope change runs again, even on the same tree', async () => {
    expect(isCurrent({ ...h }, '')).toBe(false)
    expect(isCurrent({ ...h, scope: 'session', base: 'abc123' }, '')).toBe(true)
    expect(isCurrent({ ...h, scope: 'live', base: null }, '')).toBe(true)
    expect(isCurrent({ ...h, scope: 'session', base: 'abc123' }, ' M a.ts')).toBe(false)
    expect(isCurrent({ ...h, status: 'unknown', scope: 'session', base: 'abc123' }, '')).toBe(false)
  })

  test('v offers the scope that is not shown', async () => {
    expect(switchedScope({ ...h })).toBe('session')
    expect(switchedScope({ ...h, scope: 'session', base: 'abc123' })).toBe('live')
    expect(switchedScope({ ...h, scope: 'live', base: null })).toBe('session')
  })
})
