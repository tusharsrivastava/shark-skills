#!/usr/bin/env node
/**
 * shark hook (SessionStart): the kit, not the model, starts the operator (owner decision D-20261129-2fae).
 *
 * When the project's `## Session harness` (AGENTS.md, else CLAUDE.md, in the session folder) names `/shark:operator`,
 * it prints the operator skill as session context, for each source (startup, resume, clear, compact), so a compaction
 * loads it again. It also records `{ session_id, source, at }` in `.git/shark-health/operator/<session>.json`, one for each session: the shark-overdrive
 * pane reads that marker to show "operator on". It only observes: it exits 0 on every error and prints nothing when
 * the harness does not name the operator.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, projectSection } from "../skills/code-health/scripts/project.mjs";
import { isMain } from "../skills/code-health/scripts/main.mjs";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HEALTH = join(PLUGIN_ROOT, "skills/code-health/scripts/health.mjs");
const SKILL = process.env.SHARK_OPERATOR_SKILL || join(PLUGIN_ROOT, "skills/operator/SKILL.md");
const OPERATOR = "/shark:operator";

/** A sentence that names the operator but holds it back: a ban, or a call only on a condition ("on call"). */
const HOLDS_BACK = /\b(never|not|don't|only (when|if|while)|unless|on call|if the user|when the user|when asked)\b/i;

/** True when one sentence of the section tells the session to use the operator, with no ban and no condition. */
function startsOperator(text) {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .some((sentence) => sentence.includes(OPERATOR) && !HOLDS_BACK.test(sentence));
}

/**
 * True when the `## Session harness` section of the project (this folder, else its repository) tells the session to
 * use `/shark:operator` at the start. A mention that only bans it or calls it on a condition ("Theirs leads, shark on
 * call", "Never load ...") does not start it.
 */
export function harnessNamesOperator(cwd) {
  try {
    const own = projectSection(cwd, "Session harness") ?? projectSection(findRoot(cwd), "Session harness");
    return own !== null && startsOperator(own.text);
  } catch {
    return false; // an unreadable file counts as no harness
  }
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
  const isOn = context !== null;
  if (isOn) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
  try {
    const { recordOperatorStart } = await import(HEALTH);
    const session = input?.session_id ?? null;
    recordOperatorStart(cwd, session, isOn ? { session_id: session, source, at: Date.now() } : null);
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

if (isMain(import.meta.url)) main();
