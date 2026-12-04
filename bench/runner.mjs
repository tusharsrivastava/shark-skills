#!/usr/bin/env node
/**
 * The product bench runner (D-20261203-ba14): runs one bench case as a user runs shark, with `claude -p` and the kit as
 * a plugin, in the bench container. The container is the sandbox, so the agent's shell has no sandbox of its own and
 * the whole environment, as on a developer machine. It reads the eval case format (setup.sh, prompt.md with its
 * frontmatter, graders/*.md with `regex` graders) and writes one result folder with the trace.
 *
 *   node bench/runner.mjs <case> <results folder>     (bench/docker/run.sh --run <case> runs it in the container)
 *
 * Exit codes: 0 every grader passed; 1 a grader failed; 2 a usage error or a case that did not run.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BENCH = dirname(fileURLToPath(import.meta.url));
/** A git identity for the fresh home of a case, as a developer machine has one. */
const IDENTITY = { GIT_AUTHOR_NAME: "bench", GIT_AUTHOR_EMAIL: "bench@example.com", GIT_COMMITTER_NAME: "bench", GIT_COMMITTER_EMAIL: "bench@example.com" };
/** The files of a workspace that a result keeps: what the graders and a later reading need, not the repository. */
const KEPT = ["AGENTS.md", "CLAUDE.md", ".claude", ".shark", ".git/shark-health", ".bench"];
const KIT = resolve(BENCH, "..");

/**
 * The frontmatter and the body of a Markdown file with a `---` block.
 *
 * @param {string} text The file text.
 * @returns {{ meta: object, body: string }} Values are JSON when they parse, else strings.
 *
 * @example
 * frontmatter("---\nruns: 1\n---\nHi").meta.runs; // 1
 */
export function frontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    try {
      meta[kv[1]] = JSON.parse(kv[2]);
    } catch {
      meta[kv[1]] = kv[2];
    }
  }
  return { meta, body: m[2].trim() };
}

/** A grader's regex: the eval runner's `flags`, with `(?=` and the other JavaScript syntax as written. */
const regexOf = (g) => new RegExp(g.pattern, String(g.flags ?? "").replace(/[^gimsuy]/g, ""));

/**
 * The result of one `regex` grader on a workspace and the last message.
 *
 * @param {object} g The grader frontmatter: `target` ("last_message", "trace" or { source: "file", path }), `match`
 *   ("contains" or "not_contains"), `pattern`, `flags`.
 * @param {string} workspace The case workspace.
 * @param {string} lastMessage The final reply.
 * @param {string} trace The whole stream-json trace, for a check of every tool result.
 * @returns {{ passed: boolean, explanation: string }}
 */
export function grade(g, workspace, lastMessage, trace = "") {
  if (g.type !== "regex") return { passed: false, explanation: `grader type ${g.type} is not supported by the bench runner` };
  const target = targetOf(g, workspace, lastMessage, trace);
  if (target.text === null) return { passed: g.match === "not_contains", explanation: `file ${g.target.path} does not exist` };
  const found = regexOf(g).test(target.text);
  const passed = g.match === "not_contains" ? !found : found;
  return { passed, explanation: `${found ? "pattern found" : "pattern not found"} in ${target.where}` };
}

/** The text that a grader reads, and its name; the text is null for a file that does not exist. */
function targetOf(g, workspace, lastMessage, trace) {
  if (typeof g.target === "object" && g.target?.source === "file") {
    const path = join(workspace, g.target.path);
    return { text: existsSync(path) ? readFileSync(path, "utf8") : null, where: g.target.path };
  }
  return g.target === "trace" ? { text: trace, where: "the trace" } : { text: lastMessage, where: "the last message" };
}

/** The final reply, the cost and the turns of a stream-json trace. */
export function traceFacts(trace) {
  const events = trace.split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  const result = events.findLast((e) => e.type === "result");
  return { lastMessage: result?.result ?? "", costUsd: result?.total_cost_usd ?? null, turns: result?.num_turns ?? null, isError: result?.is_error === true };
}

/** Runs the agent on the prompt in the workspace; the raw stream-json trace and the exit facts. */
function runAgent(meta, body, workspace, env) {
  const args = ["-p", body, "--plugin-dir", KIT, "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions", "--max-turns", String(meta.max_turns ?? 40)];
  const timeout = (meta.timeout_seconds ?? 900) * 1000;
  const agent = spawnSync("claude", args, { cwd: workspace, env, encoding: "utf8", timeout, maxBuffer: 512 * 1024 * 1024 });
  return { trace: agent.stdout ?? "", exit: agent.status, timedOut: agent.signal === "SIGTERM" };
}

/** The result of each grader of a case, in file order. */
function gradeCase(caseDir, workspace, lastMessage, trace) {
  const files = readdirSync(join(caseDir, "graders")).filter((f) => f.endsWith(".md")).sort();
  return files.map((f) => ({ name: f.replace(/\.md$/, ""), ...grade(frontmatter(readFileSync(join(caseDir, "graders", f), "utf8")).meta, workspace, lastMessage, trace) }));
}

/** Writes .bench/git.txt in the workspace: the last commits, then the status after `STATUS:`, for the graders. */
function writeGitFacts(workspace) {
  const git = (args) => spawnSync("git", args, { cwd: workspace, encoding: "utf8" }).stdout ?? "";
  mkdirSync(join(workspace, ".bench"), { recursive: true });
  writeFileSync(join(workspace, ".bench", "git.txt"), `${git(["log", "--format=%h %s", "-5"])}STATUS:\n${git(["status", "--porcelain", "--", ".", ":!.bench"])}`);
}

/** Copies the files of KEPT from the workspace into the result folder. */
function keepFiles(workspace, outDir) {
  for (const path of KEPT.filter((p) => existsSync(join(workspace, p)))) cpSync(join(workspace, path), join(outDir, "workspace", path), { recursive: true });
}

function run(caseName, outDir) {
  const caseDir = join(BENCH, caseName);
  if (!existsSync(join(caseDir, "prompt.md"))) return { code: 2, text: `runner: no case ${caseName}` };
  const { meta, body } = frontmatter(readFileSync(join(caseDir, "prompt.md"), "utf8"));
  const home = mkdtempSync(join(tmpdir(), "bench-home-"));
  const workspace = join(home, "cwd");
  mkdirSync(workspace);
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ...IDENTITY };
  const setup = spawnSync("bash", [join(caseDir, "setup.sh")], { cwd: workspace, env, encoding: "utf8" });
  if (setup.status !== 0) return { code: 2, text: `runner: the setup of ${caseName} failed: ${setup.stderr}` };
  const started = Date.now();
  const agent = runAgent(meta, body, workspace, env);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "trace.jsonl"), agent.trace);
  const facts = traceFacts(agent.trace);
  writeGitFacts(workspace);
  const graders = gradeCase(caseDir, workspace, facts.lastMessage, agent.trace);
  keepFiles(workspace, outDir);
  const passed = graders.every((g) => g.passed);
  const result = { case: caseName, passed, graders, ...facts, durationSeconds: Math.round((Date.now() - started) / 1000), exit: agent.exit, timedOut: agent.timedOut, workspace };
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify(result, null, 1)}\n`);
  const lines = graders.map((g) => `  ${g.passed ? "pass" : "FAIL"}  ${g.name}: ${g.explanation}`);
  return { code: passed ? 0 : 1, text: [`${caseName}: ${passed ? "passed" : "failed"} ($${facts.costUsd ?? "?"}, ${result.durationSeconds} s, ${facts.turns ?? "?"} turns)`, ...lines].join("\n") };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [caseName, outDir] = process.argv.slice(2);
  const r = caseName && outDir ? run(caseName, resolve(outDir)) : { code: 2, text: "usage: runner.mjs <case> <results folder>" };
  process.stdout.write(`${r.text}\n`);
  process.exit(r.code);
}
