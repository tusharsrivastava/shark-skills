import { describe, expect, test } from 'claude-code/testing'

import { gradeTone, reposOf, scoreBar } from '../hooks/grades'

// The kit reads the project file (D-20261130-05b1); the pane only takes its answer.
describe('reposOf', () => {
  const info = (repositories: { name: string; path: string }[]) => ({ root: '/w', repositories, commands: {} })

  test('the repositories of a workspace, else the session root, also without the kit', async () => {
    expect(reposOf(info([{ name: 'api', path: '/w/api' }]), '/w')).toEqual([{ name: 'api', path: '/w/api' }])
    expect(reposOf(info([]), '/w/app')).toEqual([{ name: 'app', path: '/w/app' }])
    expect(reposOf(null, '/w/app')).toEqual([{ name: 'app', path: '/w/app' }])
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
