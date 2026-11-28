/**
 * Converts the report of import-linter (`lint-imports`) to SARIF for shark:code-health, so an `arch:check` row can
 * run import-linter. import-linter prints text only (2.17 has no JSON or SARIF option); health.mjs calls this
 * converter when a command prints that report.
 *
 * The report lists each broken contract under "Broken contracts": the contract name, a line of dashes, then one block
 * for each rule ("app.db is not allowed to import app.web:") with one item for each import chain:
 *
 *     -   app.db.repo -> app.domain.model (l.2)
 *         app.domain.model -> app.web.views (l.1)
 *
 * Each chain becomes one result at the file of its first module and the line of its first import. The rule id is
 * `arch-<contract name as a slug>`, so the finding counts as architecture.
 */

/** True when `text` is a report of lint-imports: it ends its contract list with the kept and broken counts. */
export function isImportLinter(text) {
  return /^Contracts: \d+ kept, \d+ broken\.$/m.test(String(text ?? ""));
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const LINK = /^(\S+) -> (\S+) \(l\.(\d+)/;
const isRule = (line) => / is not allowed to import .+:$/.test(line);

/** The repository file of a module: the first that exists of `a/b.py`, `a/b/__init__.py` and both under `src/`. */
function fileOf(module, readFile) {
  const base = module.replace(/\./g, "/");
  const candidates = [`${base}.py`, `${base}/__init__.py`, `src/${base}.py`, `src/${base}/__init__.py`];
  return candidates.find((f) => readFile(f) !== null) ?? candidates[0];
}

/** The lines after the "Broken contracts" heading, or none. */
function brokenSection(lines) {
  const at = lines.findIndex((l, i) => l.trim() === "Broken contracts" && /^-+$/.test((lines[i + 1] ?? "").trim()));
  return at === -1 ? [] : lines.slice(at + 2);
}

/** The broken chains: { contract, rule, links: [{ from, to, line }] } in report order. */
function chainsOf(text) {
  const lines = brokenSection(String(text).split(/\r?\n/));
  const chains = [];
  let contract = "";
  let rule = "";
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (line !== "" && /^-+$/.test((lines[i + 1] ?? "").trim()) && !line.startsWith("-")) contract = line;
    else if (isRule(line)) rule = line.slice(0, -1);
    else if (line.startsWith("- ")) chains.push({ contract, rule, links: [] });
    const link = LINK.exec(line.replace(/^-\s+/, ""));
    if (link && chains.length > 0) chains.at(-1).links.push({ from: link[1], to: link[2], line: Number(link[3]) });
  });
  return chains.filter((c) => c.links.length > 0);
}

function resultOf(chain, readFile) {
  const first = chain.links[0];
  const path = [first.from, ...chain.links.map((l) => l.to)].join(" -> ");
  return {
    ruleId: `arch-${slug(chain.contract) || "contract"}`,
    level: "error",
    message: { text: `${chain.rule}: ${path} (${chain.contract}).` },
    locations: [{ physicalLocation: { artifactLocation: { uri: fileOf(first.from, readFile) }, region: { startLine: first.line } } }],
  };
}

/**
 * @param {string} text The report that lint-imports printed.
 * @param {(file: string) => string | null} readFile Returns the source of a repository file, or null.
 */
export function importLinterToSarif(text, readFile = () => null) {
  const results = chainsOf(text).map((c) => resultOf(c, readFile));
  const ids = [...new Set(results.map((r) => r.ruleId))];
  return {
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "import-linter", rules: ids.map((id) => ({ id })) } }, results }],
  };
}
