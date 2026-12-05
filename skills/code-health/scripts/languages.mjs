/**
 * The languages of a project and which security analyzer covers each one, for shark:code-health.
 *
 * The kit ships opengrep starter rules for Python, JS/TS, Go and Rust only. For any other language, opengrep runs with no rule,
 * and a Lizard-only row runs no security check at all: the grade then said "security A+" for code nobody checked.
 * securityGaps() names the main languages that no tool in the rows covers, so the grade says "not checked" instead.
 *
 * Coverage is read from the programs that the commands start, also behind a runner (programs.mjs): opengrep and semgrep cover the languages of their rule files, bandit covers
 * Python, gosec covers Go, Lizard covers nothing. Any other tool (CodeQL, a custom SARIF script) is trusted to cover
 * every language, so a project's own setup keeps its grade.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { programsOf } from "./programs.mjs";

/**
 * Source files by language: the one list of the kit. What counts as a source file (isSource) and what each security
 * check must cover both come from it, so a file cannot be graded without a language. Doctor uses it for the debuggers
 * and the rules too. One extension, one language: an opengrep rule reads only the files of its own language (measured
 * 2026-11-30: java reads no .kt, c no .cpp, javascript no .vue).
 */
export const LANGS = {
  python: /\.(py|pyi)$/i,
  javascript: /\.(js|mjs|cjs|jsx)$/i,
  typescript: /\.(ts|tsx|mts|cts)$/i,
  go: /\.go$/i,
  rust: /\.rs$/i,
  java: /\.java$/i,
  kotlin: /\.(kt|kts)$/i,
  scala: /\.scala$/i,
  ruby: /\.rb$/i,
  php: /\.php$/i,
  csharp: /\.cs$/i,
  c: /\.(c|h)$/i,
  cpp: /\.(cc|cpp|cxx|hpp)$/i,
  swift: /\.swift$/i,
  objectivec: /\.(m|mm)$/i,
  lua: /\.lua$/i,
  dart: /\.dart$/i,
  vue: /\.vue$/i,
  svelte: /\.svelte$/i,
  solidity: /\.sol$/i,
  elixir: /\.(ex|exs)$/i,
  erlang: /\.erl$/i,
};

/** The starter rule file of each language that has one. */
export const STARTER_RULES = { python: "sec-python.yaml", javascript: "sec-javascript.yaml", typescript: "sec-javascript.yaml", go: "sec-go.yaml", rust: "sec-rust.yaml" };

const languageOf = (file) => Object.keys(LANGS).find((l) => LANGS[l].test(file));

/** Whether a file is source code, in any language of LANGS. */
export const isSource = (file) => languageOf(file) !== undefined;

/** The starter rule file for a source file, or null. */
export const starterRule = (file) => STARTER_RULES[languageOf(file)] ?? null;

// One security language for each LANGS entry: a JS rule set checks TypeScript too.
const SECURITY_LANG = { typescript: "javascript" };
// The names that opengrep rule files use in `languages:`, as LANGS names.
const RULE_LANG = { js: "javascript", ts: "typescript", golang: "go", py: "python", "c#": "csharp", kt: "kotlin", "c++": "cpp", sol: "solidity", ex: "elixir" };

/**
 * The maintained, openly licensed security analyzer that shark suggests for a language, tested with its real SARIF
 * output (2026-11-29). `file` is the analyze:file command, or null when the tool cannot check one file (gosec reads
 * a file path as a package folder and finds nothing). Python and Go also have the opengrep starter rules.
 */
export const SECURITY_TOOLS = {
  python: { tool: "bandit", version: "1.9.4", licence: "Apache-2.0", file: "bandit -f sarif -q {file}", full: "bandit -f sarif -q -r ." },
  go: { tool: "gosec", version: "2.30.0", licence: "Apache-2.0", file: null, full: "gosec -fmt sarif -no-fail ./..." },
};

const TOOL_LANGS = { bandit: ["python"], gosec: ["go"], lizard: [] };
export const RULE_TOOLS = new Set(["opengrep", "semgrep"]);

/** Whether a program measures complexity: Lizard, or a tool that is not known and names Lizard (`make lizard`). */
function isComplexity({ name, words }) {
  if (RULE_TOOLS.has(name) || TOOL_LANGS[name]) return name === "lizard";
  return words.some((w) => /\blizard\b/i.test(w));
}

/** Which checks a command of a row does: { complexity, security }. A tool that is not known is a security check. */
export function checksOf(cmd) {
  const programs = programsOf(cmd);
  return { complexity: programs.some(isComplexity), security: programs.some((p) => !isComplexity(p)) };
}

/** The word that starts a security analyzer of one language (bandit, gosec), or null: another tool, or a runner that gets it. */
export function securityProgram(cmd) {
  const word = cmd.trim().split(/\s+/).find((w) => !/^\w+=/.test(w)) ?? "";
  return TOOL_LANGS[word.split("/").pop()]?.length ? word : null;
}

/** The rule files and folders that the words of a rule command name (`-f`, `--config`, `-c`). */
export function rulePaths(words) {
  return words.flatMap((w, i) => {
    const eq = /^(--config|-f|-c)=(.+)$/.exec(w);
    if (eq) return [eq[2]];
    return ["-f", "--config", "-c"].includes(words[i - 1]) ? [w] : [];
  });
}

function yamlFiles(path) {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? yamlFiles(join(path, e.name)) : /\.ya?ml$/.test(e.name) ? [join(path, e.name)] : []));
}

/** The languages that a rule file's `languages:` lists name, as LANGS names. */
function ruleLanguages(text) {
  const names = [];
  for (const m of text.matchAll(/languages:\s*\[([^\]]*)\]/g)) names.push(...m[1].split(","));
  for (const m of text.matchAll(/languages:\s*\n((?:\s+-\s*\S+\s*\n?)+)/g)) names.push(...m[1].split("\n").map((l) => l.replace(/^\s*-\s*/, "")));
  return names.map((n) => n.trim().replace(/["']/g, "").toLowerCase()).filter(Boolean).map((n) => RULE_LANG[n] ?? n);
}

/** The security languages that one program covers. */
function languagesOf(program, root) {
  if (RULE_TOOLS.has(program.name)) return rulePaths(program.words).flatMap((p) => yamlFiles(resolve(root, p))).flatMap((f) => ruleLanguages(readFileSync(f, "utf8")));
  if (isComplexity(program)) return [];
  return TOOL_LANGS[program.name] ?? ["*"];
}

/** The security languages that the commands cover; "*" when an unknown tool is trusted to cover them all. */
export function coveredLanguages(cmds, root) {
  return new Set(cmds.flatMap(programsOf).flatMap((program) => languagesOf(program, root)));
}

/**
 * The security languages of the files that have at least 10% of the source files and 3 files, largest first; in a
 * small project where no language has 3 files, its largest language.
 */
export function mainLanguages(files) {
  const counts = {};
  const hasCpp = files.some((f) => LANGS.cpp.test(f));
  for (const f of files) {
    const lang = hasCpp && /\.h$/i.test(f) ? "cpp" : languageOf(f); // a header of a C++ project is C++
    if (lang) counts[SECURITY_LANG[lang] ?? lang] = (counts[SECURITY_LANG[lang] ?? lang] ?? 0) + 1;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const main = ranked.filter(([, n]) => n >= 3 && n >= total * 0.1).map(([l]) => l);
  return main.length || !ranked.length ? main : [ranked[0][0]];
}

/** The main languages of `files` that no command of the row covers; none when the row has no command. */
export function securityGaps(files, cmds, root) {
  if (!cmds.length) return [];
  const covered = coveredLanguages(cmds, root);
  if (covered.has("*")) return [];
  // A TypeScript rule reads only TypeScript; with no JavaScript file, it covers all of the JS/TS code.
  if (covered.has("typescript") && !files.some((f) => LANGS.javascript.test(f))) covered.add("javascript");
  return mainLanguages(files).filter((l) => !covered.has(l));
}
