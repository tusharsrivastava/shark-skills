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
 * `arch-<contract name as a slug>`, so the finding counts as architecture. A broken contract without such a chain (a
 * custom contract type, a cycle contract) is one result at the import-linter configuration, and unreadContracts() names
 * it: the check is then not verified, never clean.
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

/** The broken contracts in report order: { name, chains: [{ rule, links: [{ from, to, line }] }] }; a chain has a link. */
function contractsOf(text) {
  const lines = brokenSection(String(text).split(/\r?\n/));
  const contracts = [];
  let rule = "";
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const chains = contracts.at(-1)?.chains;
    if (line !== "" && /^-+$/.test((lines[i + 1] ?? "").trim()) && !line.startsWith("-")) contracts.push({ name: line, chains: [] });
    else if (isRule(line)) rule = line.slice(0, -1);
    else if (line.startsWith("- ")) chains?.push({ rule, links: [] });
    const link = LINK.exec(line.replace(/^-\s+/, ""));
    if (link) chains?.at(-1)?.links.push({ from: link[1], to: link[2], line: Number(link[3]) });
  });
  return contracts.map(({ name, chains }) => ({ name, chains: chains.filter((c) => c.links.length > 0) }));
}

const brokenCount = (text) => Number(/^Contracts: \d+ kept, (\d+) broken\.$/m.exec(String(text))?.[1] ?? 0);

/** The names of the broken contracts whose import chains the report does not give in a form that is read here. */
export function unreadContracts(text) {
  const contracts = contractsOf(text);
  const missing = Math.max(0, brokenCount(text) - contracts.length);
  return [...contracts.filter((c) => !c.chains.length).map((c) => c.name), ...Array(missing).fill("no details in the report")];
}

const resultAt = (ruleId, text, uri, startLine) => ({
  ruleId,
  level: "error",
  message: { text },
  locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine } } }],
});

function resultOf(contract, chain, readFile) {
  const first = chain.links[0];
  const path = [first.from, ...chain.links.map((l) => l.to)].join(" -> ");
  return resultAt(`arch-${slug(contract) || "contract"}`, `${chain.rule}: ${path} (${contract}).`, fileOf(first.from, readFile), first.line);
}

const CONFIGS = [".importlinter", "setup.cfg", "pyproject.toml"];

/** One result for an unread contract; `n` keeps the rule ids of two contracts apart, because a finding is one for each rule and line. */
function unreadResult(name, n, readFile) {
  const config = CONFIGS.find((f) => readFile(f) !== null) ?? CONFIGS[0];
  return resultAt(`arch-${slug(name) || "contract"}${n ? `-${n + 1}` : ""}`, `Broken contract, its import chains were not read: ${name}.`, config, 1);
}

/**
 * Converts the report of lint-imports. There are at least as many results as broken contracts.
 *
 * @param {string} text The report that lint-imports printed.
 * @param {(file: string) => string | null} readFile Returns the source of a repository file, or null.
 */
export function importLinterToSarif(text, readFile = () => null) {
  const read = contractsOf(text).flatMap(({ name, chains }) => chains.map((c) => resultOf(name, c, readFile)));
  const unread = unreadContracts(text);
  const results = [...read, ...unread.map((name, i) => unreadResult(name, unread.slice(0, i).filter((x) => x === name).length, readFile))];
  const ids = [...new Set(results.map((r) => r.ruleId))];
  return {
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "import-linter", rules: ids.map((id) => ({ id })) } }, results }],
  };
}
