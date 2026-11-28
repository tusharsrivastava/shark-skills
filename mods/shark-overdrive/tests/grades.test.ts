import { describe, expect, test } from 'claude-code/testing'

import { gradeTone, reposFrom, scoreBar } from '../hooks/grades'

describe('reposFrom', () => {
  test('reads the workspace table: names, relative and absolute paths; skips the header and placeholders', async () => {
    const text = [
      '# AGENTS.md: acme workspace',
      '',
      '## Repositories',
      '',
      '| Name | Path | Remote | Role |',
      '| --- | --- | --- | --- |',
      '| api | `./api` | git@x:api | backend |',
      '| web | `web` | none | frontend |',
      '| infra | `/srv/infra` | none | ops |',
      '| <name> | `<path from the check>` | <remote> | <role> |',
      '',
      '## Invariants',
    ].join('\n')
    expect(reposFrom(text, '/w')).toEqual([
      { name: 'api', path: '/w/api' },
      { name: 'web', path: '/w/web' },
      { name: 'infra', path: '/srv/infra' },
    ])
  })

  test('no Repositories section: no repositories', async () => {
    expect(reposFrom('# AGENTS.md\n\n## Commands\n', '/w')).toEqual([])
  })
})

describe('scoreBar', () => {
  test('a heavy line for the score and a dotted track for the rest, together the cells', async () => {
    expect(scoreBar(100, 8)).toEqual({ fill: '━━━━━━━━', track: '' })
    expect(scoreBar(50, 8)).toEqual({ fill: '━━━━', track: '····' })
    expect(scoreBar(75, 10)).toEqual({ fill: '━━━━━━━━', track: '··' })
    expect(scoreBar(0, 4)).toEqual({ fill: '', track: '····' })
  })

  test('no score: the whole track', async () => {
    expect(scoreBar(null, 4)).toEqual({ fill: '', track: '····' })
  })
})

describe('gradeTone', () => {
  test('A teal, B green, C amber, D and F coral, none muted', async () => {
    expect(['A+', 'A-', 'B', 'C+', 'D', 'F', null].map(gradeTone)).toEqual(['accent', 'accent', 'green', 'amber', 'coral', 'coral', 'muted'])
  })
})
