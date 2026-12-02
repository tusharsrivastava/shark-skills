import { EMPTY_GRADES } from '../../model/grades'
import { EMPTY_HEALTH } from '../../model/health'
import { atom, read, update, type EngineInterface } from 'claude-code'
import type { Activity, Board, Grades, Health, Lane } from '../../../types'
// Drawn state lives in $.state, so a hot reload keeps it (types/index.d.ts).
// Change a shape tag when its type changes: an older stored value then reads
// as the initial one.
const EMPTY_BOARD: Board = { questions: [], next: [], queue: 0, handoffPath: null, branch: null, changed: null }
const boardState = atom({ plugin: 'shark-overdrive', key: 'board' } as const, EMPTY_BOARD, { shape: 'board-1' })
const laneState = atom({ plugin: 'shark-overdrive', key: 'lanes' } as const, [] as Lane[], { shape: 'lanes-1' })

const healthState = atom({ plugin: 'shark-overdrive', key: 'health' } as const, EMPTY_HEALTH, { shape: 'health-1' })
const gradesState = atom({ plugin: 'shark-overdrive', key: 'grades' } as const, EMPTY_GRADES, { shape: 'grades-1' })
const activityState = atom({ plugin: 'shark-overdrive', key: 'activity' } as const, {} as Activity, { shape: 'activity-1' })

// A colour between two hex colours: t = 0 gives a, t = 1 gives b.

export function readBoard($: EngineInterface) {
  return read($, boardState)
}
export function updateBoard($: EngineInterface, change: (value: Board) => Board) {
  return update($, boardState, change)
}

export function readLanes($: EngineInterface) {
  return read($, laneState)
}
export function updateLanes($: EngineInterface, change: (value: Lane[]) => Lane[]) {
  return update($, laneState, change)
}

export function readActivity($: EngineInterface) {
  return read($, activityState)
}
export function updateActivity($: EngineInterface, change: (value: Activity) => Activity) {
  return update($, activityState, change)
}

export function readHealth($: EngineInterface) {
  return read($, healthState)
}
export function updateHealth($: EngineInterface, change: (value: Health) => Health) {
  return update($, healthState, change)
}

export function readGrades($: EngineInterface) {
  return read($, gradesState)
}
export function updateGrades($: EngineInterface, change: (value: Grades) => Grades) {
  return update($, gradesState, change)
}
