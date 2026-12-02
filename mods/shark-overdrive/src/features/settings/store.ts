import { FIELDS, type Value } from '../../model/settings'
import type { Source } from '../../views/settings'
import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface
export const PLUGIN = 'shark-overdrive'

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Gives the options that one settings source holds for this plugin, under any key that names it, such as `shark-overdrive@inline`. */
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

/** Tells for each field if its value comes from the user settings or is the default. */
export async function readSources($: Engine) {
  const found: Record<string, Source> = {}
  for (const field of FIELDS) found[field.key] = 'default'
  try {
    const held = optionsIn(await $.settings.read({ source: 'user' }))
    for (const field of FIELDS) if (field.key in held) found[field.key] = 'user'
  } catch {}
  return found
}

/** Gives the key that the plugin's settings use in the files, the same key as the /config menu. */
export async function pluginKey($: Engine) {
  try {
    const row = (await $.config.list()).find(r => FIELDS.some(f => r.key.endsWith(`.${f.key}`)) && r.key.startsWith(PLUGIN))
    if (row !== undefined) return row.key.slice(0, row.key.lastIndexOf('.'))
  } catch {}
  return PLUGIN
}

/**
 * Saves each value to the user settings with `$.config.set`.
 * Claude Code reads a mod's options only from the user settings, so a save elsewhere does nothing (D-20261130-cd90).
 *
 * @returns An empty string, or `Not saved: <field>: <reason>` for the first value that the engine denies.
 */
export async function saveToUser($: Engine, key: string, values: Record<string, Value>) {
  for (const [field, value] of Object.entries(values)) {
    const result = await $.config.set({ key: `${key}.${field}`, value })
    if ('deny' in result && result.deny !== undefined) return `Not saved: ${field}: ${String(result.deny)}`
  }
  return ''
}
