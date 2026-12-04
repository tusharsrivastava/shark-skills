import type { EngineInterface as Engine } from 'claude-code'

export const SCRIPT = 'skills/code-health/scripts/health.mjs'

let scriptPath: string | null | undefined

/** The path of the code-health script of the kit, or null. The lookup runs once for each module load. */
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

/** The session id of this pane, as the kit's hooks get it, with the characters that a file name cannot hold replaced; or null. */
async function sessionName($: Engine): Promise<string | null> {
  try {
    const id = (await $.process.hookEnv()).CLAUDE_CODE_SESSION_ID
    return id === undefined || id === '' ? null : id.replace(/[^\w.-]/g, '-')
  } catch {
    return null
  }
}

/** The shark data folders: `<config>/plugins/data/shark*`, without the folder of this mod. */
async function sharkDataDirs($: Engine): Promise<string[]> {
  const home = (await $.env.get('HOME')) ?? ''
  const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`
  const dataDir = `${config}/plugins/data`
  const names = (await $.fs.list(dataDir)).map(entry => entry.name)
  return names.filter(name => name.startsWith('shark') && !name.startsWith('shark-overdrive')).map(name => `${dataDir}/${name}`)
}

/** The first data folder and root of a list of records whose root holds the kit script, or null. */
async function firstKit($: Engine, records: { data: string; record: string }[]): Promise<{ data: string; root: string } | null> {
  for (const { data, record } of records) {
    if (!(await $.fs.exists(record))) continue
    const root = (await $.fs.read(record)).trim()
    if (root !== '' && (await $.fs.exists(`${root}/${SCRIPT}`))) return { data, root }
  }
  return null
}

/**
 * shark's data folder (the shark tool folder) and plugin root: the kit that this session's SessionStart hook recorded
 * (`sessions/<id>`, T-20261203-0c1e), else the last kit from the `plugin-root` record.
 */
export async function sharkDataDir($: Engine): Promise<{ data: string; root: string } | null> {
  try {
    const dirs = await sharkDataDirs($)
    const session = await sessionName($)
    const own = session === null ? null : await firstKit($, dirs.map(data => ({ data, record: `${data}/sessions/${session}` })))
    if (own !== null) return own
    for (const data of dirs) {
      const found = await firstKit($, (await recordsIn($, data)).map(record => ({ data, record })))
      if (found !== null) return found
    }
  } catch (error) {
    $.ui.log(`shark-overdrive: shark data folder not found: ${String(error)}`, { to: 'debug' })
  }
  return null
}

async function findScript($: Engine): Promise<string | null> {
  const found = await sharkDataDir($)
  return found === null ? null : `${found.root}/${SCRIPT}`
}
