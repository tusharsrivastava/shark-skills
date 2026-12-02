import { describe, expect, test } from 'claude-code/testing'

import { markerIsFor } from '../src/model/operator-marker'

// Owner decision D-20261129-2fae: the kit's SessionStart hook writes the marker; the pane shows "operator on"
// only when the marker names this session.
describe('markerIsFor', () => {
  test('a marker of this session turns the operator on', () => {
    expect(markerIsFor('{"session_id":"s1","source":"compact","at":1}', 's1')).toBe(true)
  })

  test('a marker of another session leaves it off', () => {
    expect(markerIsFor('{"session_id":"s0","source":"startup","at":1}', 's1')).toBe(false)
  })

  test('no marker, an empty file or a broken file leaves it off', () => {
    expect(markerIsFor('', 's1')).toBe(false)
    expect(markerIsFor('not json', 's1')).toBe(false)
    expect(markerIsFor('{}', 's1')).toBe(false)
  })
})
