import { atom, read, update, type EngineInterface } from 'claude-code'
import type { Reading } from '../../../types'
const EMPTY: Reading = { docs: {}, active: null, selected: 0 }
const readingState = atom({ plugin: 'shark-overdrive', key: 'reading' } as const, EMPTY, { shape: 'reading-1' })

export function readReading($: EngineInterface) {
  return read($, readingState)
}
export function updateReading($: EngineInterface, change: (value: Reading) => Reading) {
  return update($, readingState, change)
}
