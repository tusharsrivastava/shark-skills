import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_CONTEXT, skillBody, startContext } from "./operator-start.mjs";

// Owner decision D-20261129-2fae: the kit starts the operator at each session start; the pane reads the marker.

const HOOK = fileURLToPath(new URL("./operator-start.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function project(files, { git = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "operator-start-"));
  dirs.push(dir);
  if (git) execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}
const NAMES = "# P\n\n## Session harness\n\nInvoke `/shark:operator` first.\n\n## Other\n\nx\n";
const STUB = "---\nname: operator\ndescription: x\n---\n\n# Operator\n\nRun ${CLAUDE_PLUGIN_ROOT}/a.\n";
const stubFile = (() => {
  const dir = mkdtempSync(join(tmpdir(), "operator-skill-"));
  dirs.push(dir);
  writeFileSync(join(dir, "SKILL.md"), STUB);
  return join(dir, "SKILL.md");
})();
const hook = (input) =>
  spawnSync("node", [HOOK], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, SHARK_OPERATOR_SKILL: stubFile } });
const marker = (dir, session = "s") => join(dir, `.git/shark-health/operator/${session}.json`);

test("a harness that names the operator prints the skill body as session context and writes the marker", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  const r = hook({ hook_event_name: "SessionStart", source: "compact", session_id: "s1", cwd });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, "SessionStart");
  assert.match(out.additionalContext, /^shark: the operator is on for this session \(loaded by the kit at compact\); follow it\.\n\n/);
  assert.match(out.additionalContext, /# Operator/);
  const m = JSON.parse(readFileSync(marker(cwd, "s1"), "utf8"));
  assert.deepEqual([m.session_id, m.source, typeof m.at], ["s1", "compact", "number"]);
});

test("CLAUDE.md is read when AGENTS.md is absent", () => {
  const cwd = project({ "CLAUDE.md": NAMES });
  assert.match(hook({ source: "startup", session_id: "s", cwd }).stdout, /operator is on/);
});

test("a harness without the operator, another skill, or no file: no output and no marker", () => {
  for (const files of [
    { "AGENTS.md": "## Session harness\n\nInvoke `/x` first.\n" },
    { "AGENTS.md": "## Commands\n\nnone\n" },
    {},
  ]) {
    const cwd = project(files);
    const r = hook({ source: "startup", session_id: "s", cwd });
    assert.deepEqual([r.status, r.stdout], [0, ""]);
    assert.equal(existsSync(marker(cwd)), false);
  }
});

test("outside a git repository the context prints and the marker is skipped", () => {
  const cwd = project({ "AGENTS.md": NAMES }, { git: false });
  const r = hook({ source: "startup", session_id: "s", cwd });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /operator is on/);
  assert.equal(existsSync(join(cwd, ".shark/.cache/operator")), false);
});

test("an unreadable file and bad input exit 0 with no output", () => {
  const cwd = project({});
  mkdirSync(join(cwd, "AGENTS.md"));
  assert.deepEqual([hook({ source: "startup", cwd }).status, hook({ source: "startup", cwd }).stdout], [0, ""]);
  const r = spawnSync("node", [HOOK], { input: "not json", encoding: "utf8" });
  assert.deepEqual([r.status, r.stdout], [0, ""]);
});

test("skillBody strips the frontmatter and substitutes the plugin root", () => {
  const text = "---\nname: operator\ndescription: x\n---\n\n# Operator\n\nRun ${CLAUDE_PLUGIN_ROOT}/a and ${CLAUDE_PLUGIN_ROOT}/b.\n";
  assert.equal(skillBody(text, "/p"), "# Operator\n\nRun /p/a and /p/b.");
});

test("the printed context holds the real plugin root, not the variable", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  const ctx = JSON.parse(hook({ source: "startup", session_id: "s", cwd }).stdout).hookSpecificOutput.additionalContext;
  assert.equal(ctx.includes("${CLAUDE_PLUGIN_ROOT}"), false);
  assert.equal(ctx.includes("name: operator"), false);
});

test("a context over the limit becomes the lead line and an ask to load the skill", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  const long = `---\nname: operator\n---\n${"x".repeat(MAX_CONTEXT)}`;
  const ctx = startContext(cwd, "startup", long);
  assert.match(ctx, /^shark: the operator is on for this session \(loaded by the kit at startup\); follow it\.\n\nInvoke the Skill tool with skill `shark:operator` now/);
  assert.ok(ctx.length < 400);
});

test("a context within the limit keeps the skill body", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  const ctx = startContext(cwd, "startup", "---\nname: operator\n---\n# Operator\n\nbody", MAX_CONTEXT);
  assert.match(ctx, /# Operator\n\nbody$/);
});

test("the real operator skill fits the limit today; a longer one needs the short branch", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  const skill = readFileSync(fileURLToPath(new URL("../skills/operator/SKILL.md", import.meta.url)), "utf8");
  const ctx = startContext(cwd, "compact", skill);
  assert.ok(ctx.includes("# Operator"), `the skill is over ${MAX_CONTEXT} characters: the hook sends only the ask`);
  assert.ok(ctx.length <= MAX_CONTEXT);
});

// The audit of 2026-11-30: one marker for each git folder, so a second session overwrote the first one's.
test("two sessions in one repository keep their own markers", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  for (const session of ["s1", "s2"]) hook({ source: "startup", session_id: session, cwd });
  assert.deepEqual(["s1", "s2"].map((s) => JSON.parse(readFileSync(marker(cwd, s), "utf8")).session_id), ["s1", "s2"]);
});

test("a session start without the operator removes the session's marker, and no other", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  for (const session of ["s1", "s2"]) hook({ source: "startup", session_id: session, cwd });
  writeFileSync(join(cwd, "AGENTS.md"), "## Session harness\n\nNone.\n");
  hook({ source: "clear", session_id: "s1", cwd });
  assert.deepEqual(["s1", "s2"].map((s) => existsSync(marker(cwd, s))), [false, true]);
});

test("markers older than 14 days are removed at a session start", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  hook({ source: "startup", session_id: "old", cwd });
  const past = new Date(Date.now() - 15 * 86_400_000);
  utimesSync(marker(cwd, "old"), past, past);
  hook({ source: "startup", session_id: "new", cwd });
  assert.deepEqual(["old", "new"].map((s) => existsSync(marker(cwd, s))), [false, true]);
});

test("a session id never leaves the marker folder", () => {
  const cwd = project({ "AGENTS.md": NAMES });
  hook({ source: "startup", session_id: "../../x", cwd });
  assert.equal(existsSync(join(cwd, ".git/x.json")), false);
  assert.equal(existsSync(marker(cwd, ".._.._x")), true);
});

// Each text that `/shark:init` can write for `## Session harness` (skills/init/SKILL.md, "Session harness" table).
const initTexts = () => {
  const init = readFileSync(fileURLToPath(new URL("../skills/init/SKILL.md", import.meta.url)), "utf8");
  const row = (name) => new RegExp(`\\*\\*${name}\\*\\*[^|]*\\| "([^"]*)" \\| \`(shark-operator-start: (?:on|off))\``).exec(init);
  const dflt = /template default: "([^"]*)", with the marker line `(shark-operator-start: (?:on|off))`/.exec(init.replace(/\n(?!\n)/g, " "));
  return {
    onCall: row("Theirs leads, shark on call"),
    leads: row("shark leads"),
    split: row("Split by mode"),
    dflt,
  };
};
const harness = (text) => project({ "AGENTS.md": `## Session harness\n\n${text}\n` });
const starts = (text) => startContext(harness(text), "startup", "BODY") !== null;
const wrap = (text, width) => {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line].join("\n");
};

test("the text and the marker that init writes for each choice agree with the hook (O7)", () => {
  const t = initTexts();
  for (const [name, expected] of [["onCall", false], ["leads", true], ["split", false], ["dflt", true]]) {
    assert.ok(t[name], `init/SKILL.md has no text and marker for ${name}`);
    const [, text, marker] = t[name];
    assert.equal(starts(`${text}\n\n${marker}`), expected, name);
  }
  assert.deepEqual([t.onCall[2], t.leads[2], t.split[2], t.dflt[2]], ["shark-operator-start: off", "shark-operator-start: on", "shark-operator-start: off", "shark-operator-start: on"]);
});

describe("the operator start with and without a marker", () => {
  test("the marker starts the operator (O1)", () => {
    assert.equal(starts("Use `/x` for all work.\nshark-operator-start: on"), true);
  });

  test("the marker wins over the text (O2)", () => {
    assert.equal(starts("Invoke `/shark:operator` first, before the first answer.\nshark-operator-start: off"), false);
  });

  test("a wrapped on-call text does not start the operator (O3)", () => {
    const text = initTexts().onCall[1];
    for (const name of ["/x", "/orchestrate", "/conductor", "/acme:conductor", "/delivery:session-conductor"])
      for (const width of [72, 80, 120]) assert.equal(starts(wrap(text.replaceAll("/x", name), width)), false, `${name} at ${width}`);
  });

  test("the template sentence starts the operator (O4)", () => {
    assert.equal(starts("Invoke `/shark:operator` first, before the first answer."), true);
    assert.equal(starts("Invoke `/shark:operator` first,\nbefore the first answer."), true);
    assert.equal(starts("Invoke `/shark:operator`\nfirst, before the first answer."), true);
  });

  test("a ban across a line break does not start it (O5)", () => {
    assert.equal(starts("Never load\n`/shark:operator`."), false);
  });

  test("free text needs the marker (O6)", () => {
    assert.equal(starts("Do not answer before you invoke `/shark:operator`."), false);
  });
});

test("a harness that bans or conditions the operator does not start it", () => {
  for (const text of [
    "Never load `/shark:operator`; use `/x`.",
    "Do not invoke `/shark:operator`.",
    "Use `/shark:operator` only when the user asks.",
    "Use `/x`. Use `/shark:operator` unless `/x` is on.",
  ]) assert.equal(starts(text), false, text);
});
