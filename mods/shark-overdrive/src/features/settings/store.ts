import { FIELDS, type Value } from '../../model/settings'
import type { Source } from '../../views/settings'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface
export const PLUGIN = 'shark-overdrive'

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

// The options that one settings source holds for this plugin, under any key
// that names it (`shark-overdrive`, `shark-overdrive@inline`, ...).
export const optionsIn = (settings: unknown): Json => {
  if (!isObject(settings) || !isObject(settings.pluginConfigs)) return {}
  const configs = settings.pluginConfigs
  const merged: Json = {}
  for (const [name, entry] of Object.entries(configs)) {
    if ((name === PLUGIN || name.startsWith(`${PLUGIN}@`)) && isObject(entry) && isObject(entry.options)) {
      Object.assign(merged, entry.options)
    }
  }
  return merged
}

// Where each field's value comes from: the user settings or the default.
export async function readSources($: Engine) {
  const found: Record<string, Source> = {}
  for (const field of FIELDS) found[field.key] = 'default'
  try {
    const held = optionsIn(await $.settings.read({ source: 'user' }))
    for (const field of FIELDS) if (field.key in held) found[field.key] = 'user'
  } catch {
    // Settings that cannot be read set nothing.
  }
  return found
}

// The key this plugin's settings use in the files: the one /config uses.
export async function pluginKey($: Engine) {
  try {
    const row = (await $.config.list()).find(r => FIELDS.some(f => r.key.endsWith(`.${f.key}`)) && r.key.startsWith(PLUGIN))
    if (row !== undefined) return row.key.slice(0, row.key.lastIndexOf('.'))
  } catch {
    // Fall back to the plain name.
  }
  return PLUGIN
}

export async function saveToUser($: Engine, key: string, values: Record<string, Value>) {
  for (const [field, value] of Object.entries(values)) {
    const result = await $.config.set({ key: `${key}.${field}`, value })
    if ('deny' in result && result.deny !== undefined) return `Not saved: ${field}: ${String(result.deny)}`
  }
  return ''
}
