import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

export const SCRIPT = 'skills/code-health/scripts/health.mjs'

let scriptPath: string | null | undefined // undefined: not looked for yet

// shark's SessionStart hook writes its plugin root into its data folder
// (`<config>/plugins/data/<shark…>/plugin-root`, the last root, and one file
// for each root in `plugin-roots/`). The first root that still holds the
// code-health script is the one, so a kit copy that is gone does not hide it.
// Also used by grades.ts: one lookup per module load.
export async function findHealthScript($: Engine): Promise<string | null> {
  if (scriptPath === undefined) scriptPath = await findScript($)
  return scriptPath
}

/** The root records of a data folder: the last root first, then one for each root. */
async function recordsIn($: Engine, data: string): Promise<string[]> {
  const records: string[] = []
  if (await $.fs.exists(`${data}/plugin-root`)) records.push(`${data}/plugin-root`)
  if (await $.fs.exists(`${data}/plugin-roots`)) {
    for (const entry of await $.fs.list(`${data}/plugin-roots`)) records.push(`${data}/plugin-roots/${entry.name}`)
  }
  return records
}

/** shark's data folder (the shark tool folder) and plugin root, from its `plugin-root` record. */
export async function sharkDataDir($: Engine): Promise<{ data: string; root: string } | null> {
  try {
    const home = (await $.env.get('HOME')) ?? ''
    const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`
    const dataDir = `${config}/plugins/data`
    for (const entry of await $.fs.list(dataDir)) {
      if (!entry.name.startsWith('shark') || entry.name.startsWith('shark-overdrive')) continue
      const data = `${dataDir}/${entry.name}`
      for (const record of await recordsIn($, data)) {
        const root = (await $.fs.read(record)).trim()
        if (root !== '' && (await $.fs.exists(`${root}/${SCRIPT}`))) return { data, root }
      }
    }
  } catch (error) {
    $.ui.log(`shark-overdrive: shark data folder not found: ${String(error)}`, { to: 'debug' })
  }
  return null
}

export async function findScript($: Engine): Promise<string | null> {
  const found = await sharkDataDir($)
  return found === null ? null : `${found.root}/${SCRIPT}`
}
