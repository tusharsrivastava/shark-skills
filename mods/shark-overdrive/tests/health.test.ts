import { describe, expect, test } from 'claude-code/testing'

import { healthFrom } from '../hooks/health'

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
