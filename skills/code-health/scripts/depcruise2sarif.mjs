/**
 * Converts dependency-cruiser output (`depcruise --output-type json`) to SARIF for shark:code-health, so an
 * `arch:check` row can run dependency-cruiser. health.mjs calls it when a command prints that JSON.
 *
 * Each violation becomes one result at the importing file. The rule id is `arch-<rule name>`, so the finding counts
 * as architecture. The JSON has no line numbers: the result points at the line of the import in the source when
 * `readFile` finds it, else at line 1. The line keeps the finding's fingerprint stable when other imports change.
 */

const LEVEL = { error: "error", warn: "warning", info: "note" };

/** True when `text` is the JSON reporter's output: modules and a summary with a violations list. */
export function isDepcruise(text) {
  try {
    const j = JSON.parse(text);
    return Array.isArray(j?.modules) && Array.isArray(j?.summary?.violations);
  } catch {
    return false;
  }
}

const quoted = (spec) => [`"${spec}"`, `'${spec}'`, `\`${spec}\``];

/** The 1-based line of the import of `spec` in `file`, or 1 when the source or the import is not found. */
function importLine(readFile, file, spec) {
  if (!spec) return 1;
  const lines = (readFile(file) ?? "").split(/\r?\n/);
  const i = lines.findIndex((l) => quoted(spec).some((q) => l.includes(q)));
  return i === -1 ? 1 : i + 1;
}

function messageOf(v) {
  const base = `${v.from} imports ${v.to} (${v.rule.name})`;
  if (!Array.isArray(v.cycle) || v.cycle.length === 0) return `${base}.`;
  const loop = [v.from, ...v.cycle.map((c) => c.name ?? c)];
  return `${base}: cycle: ${loop.join(" -> ")}.`;
}

function resultOf(v, readFile) {
  return {
    ruleId: `arch-${v.rule.name}`,
    level: LEVEL[v.rule.severity] ?? "warning",
    message: { text: messageOf(v) },
    locations: [{ physicalLocation: { artifactLocation: { uri: v.from }, region: { startLine: importLine(readFile, v.from, v.unresolvedTo ?? v.to) } } }],
  };
}

/**
 * @param {{ summary: { violations: object[] } }} report The parsed JSON reporter output.
 * @param {(file: string) => string | null} readFile Returns the source of a repository file, or null.
 */
export function depcruiseToSarif(report, readFile = () => null) {
  const violations = report?.summary?.violations ?? [];
  const results = violations.map((v) => resultOf(v, readFile));
  const ids = [...new Set(results.map((r) => r.ruleId))];
  return {
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "dependency-cruiser", rules: ids.map((id) => ({ id })) } }, results }],
  };
}
