#!/usr/bin/env node
/**
 * shark hook (SessionStart): the kit, not the model, starts the operator (owner decision D-20261129-2fae).
 *
 * When the project's `## Session harness` (AGENTS.md, else CLAUDE.md, in the session folder) names `/shark:operator`,
 * it prints the operator skill as session context, for each source (startup, resume, clear, compact), so a compaction
 * loads it again. It also records `{ session_id, source, at }` in `.git/shark-health/operator.json`: the shark-overdrive
 * pane reads that marker to show "operator on". It only observes: it exits 0 on every error and prints nothing when
 * the harness does not name the operator.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HEALTH = join(PLUGIN_ROOT, "skills/code-health/scripts/health.mjs");
const SKILL = process.env.SHARK_OPERATOR_SKILL || join(PLUGIN_ROOT, "skills/operator/SKILL.md");
const OPERATOR = "/shark:operator";

/** True when the `## Session harness` section of the first project file that has one names `/shark:operator`. */
export function harnessNamesOperator(cwd) {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const file = join(cwd, name);
    try {
      if (!existsSync(file)) continue;
      const section = /^## Session harness\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readFileSync(file, "utf8"));
      if (section !== null) return section[1].includes(OPERATOR);
    } catch {
      // An unreadable file counts as no harness.
    }
  }
  return false;
}

/** The skill text without its frontmatter, with `${CLAUDE_PLUGIN_ROOT}` replaced by the plugin folder. */
export function skillBody(text, pluginRoot = PLUGIN_ROOT) {
  return text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .trim()
    .split("${CLAUDE_PLUGIN_ROOT}")
    .join(pluginRoot);
}

/** The most characters of context to print: Claude Code replaces a hook output over 10,000 with a preview. */
export const MAX_CONTEXT = 9500;

const TOO_LONG = "Invoke the Skill tool with skill `shark:operator` now, before your first answer; the full text is too long for the start hook.";

/**
 * Returns the context text of one session start, or null when the harness does not name the operator.
 * The text is the lead line and the skill body, or the lead line and an ask to load the skill when it is over `limit`.
 */
export function startContext(cwd, source, skillText, limit = MAX_CONTEXT) {
  if (!harnessNamesOperator(cwd)) return null;
  const lead = `shark: the operator is on for this session (loaded by the kit at ${source}); follow it.`;
  const full = `${lead}\n\n${skillBody(skillText)}`;
  return full.length > limit ? `${lead}\n\n${TOO_LONG}` : full;
}

async function handle(input) {
  const cwd = input?.cwd || process.cwd();
  const source = typeof input?.source === "string" ? input.source : "startup";
  const context = startContext(cwd, source, readFileSync(SKILL, "utf8"));
  if (context === null) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
  try {
    const { recordOperatorStart } = await import(HEALTH);
    recordOperatorStart(cwd, { session_id: input?.session_id ?? null, source, at: Date.now() });
  } catch {
    // No marker: the pane then waits for a manual /shark:operator.
  }
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", async () => {
    try {
      await handle(JSON.parse(raw));
    } catch {
      // Starting the operator failed; the session goes on without it.
    }
    process.exit(0);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main();
