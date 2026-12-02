import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { handoffFacts, loadProject, main } from "./health.mjs";
import { findRoot, projectSection, projectText, readSecretsPolicy, repositories, sectionOf } from "./project.mjs";

// D-20261130-05b1: one reader for the project file, section by section: CLAUDE.md first, then AGENTS.md. Before, some
// readers took AGENTS.md first and some CLAUDE.md, so with both files the hooks, the review and the pane disagreed.
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function project(files, { git = true } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "project-")));
  dirs.push(dir);
  if (git) spawnSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const commands = (cmd) => `## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| \`analyze:file\` | \`${cmd}\` | |\n`;

describe("sections", () => {
  test("a section ends at the next one; a longer name, a subsection and a missing section are not it", () => {
    const text = "# T\n\n## Secrets extra\n\nno\n\n## Secrets\n\nyes\n\n### Sub\n\nin\n\n## Next\n\nout\n";
    assert.equal(sectionOf(text, "Secrets").trim(), "yes\n\n### Sub\n\nin");
    assert.equal(sectionOf(text, "Nothing"), null);
  });

  test("CLAUDE.md first, then AGENTS.md, for each section on its own", () => {
    const dir = project({ "CLAUDE.md": "# C\n\n## Docs layout\n\nfrom claude\n", "AGENTS.md": "# A\n\n## Docs layout\n\nfrom agents\n\n## Secrets\n\nfrom agents\n" });
    const own = projectSection(dir, "Docs layout");
    assert.deepEqual([own.file, own.text.trim()], ["CLAUDE.md", "from claude"]);
    assert.equal(projectSection(dir, "Secrets").file, "AGENTS.md");
    assert.equal(projectSection(dir, "Nothing"), null);
  });

  test("the merged text gives the same answers, and the end of one file does not run into the next", () => {
    const dir = project({ "CLAUDE.md": "## Docs layout\n\nfrom claude\n", "AGENTS.md": "# Title of agents\n\npreamble\n\n## Docs layout\n\nfrom agents\n" });
    assert.equal(sectionOf(projectText(dir), "Docs layout").trim(), "from claude");
  });

  test("the root: the nearest folder with .git, else the folder itself", () => {
    const dir = project({ "a/b/x.txt": "" });
    assert.equal(findRoot(join(dir, "a/b")), dir);
    const plain = project({ "a/x.txt": "" }, { git: false });
    assert.equal(findRoot(join(plain, "a")), join(plain, "a"));
  });
});

describe("repositories", () => {
  const table = (rows) => `## Repositories\n\n| Name | Path | Remote | Role |\n| --- | --- | --- | --- |\n${rows}\n`;
  test("with or without backticks; the header, the divider and the template placeholder are not rows", () => {
    const text = table("| api | `../api` | none | API |\n| web | ./web | none | UI |\n| <name> | `<path>` | | |\n| abs | `/x/abs` | | |");
    assert.deepEqual(repositories(text, "/w/ws"), [
      { name: "api", path: "/w/api" },
      { name: "web", path: "/w/ws/web" },
      { name: "abs", path: "/x/abs" },
    ]);
    assert.deepEqual(repositories("# none\n", "/w"), []);
  });
});

describe("every reader of a project with both files agrees", () => {
  const layout = (file) => `## Docs layout\n\n| Item | Path |\n| --- | --- |\n| Handoff file | \`${file}\` |\n`;
  const CLAUDE = [
    "# C\n\n@AGENTS.md\n",
    commands("claude-tool {file}"),
    layout("CLAUDE-HANDOFF.md"),
    "## Secrets\n\n- Never read or write: `claude.cert`.\n",
    "## Session harness\n\nInvoke `/shark:operator` first.\n",
  ].join("\n");
  const AGENTS = [
    "# A\n",
    commands("agents-tool {file}"),
    layout("AGENTS-HANDOFF.md"),
    "## Secrets\n\n- Never read or write: `agents.cert`.\n",
    "## Session harness\n\nNone.\n",
    "## Quality budgets\n\n| Key | Default |\n| --- | --- |\n| `ccn.warn` | 7 |\n",
    "## Repositories\n\n| Name | Path | Remote | Role |\n| --- | --- | --- | --- |\n| api | ./api | none | API |\n",
  ].join("\n");
  const make = () => project({ "CLAUDE.md": CLAUDE, "AGENTS.md": AGENTS, "CLAUDE-HANDOFF.md": "## Queue\n\n- one\n", "AGENTS-HANDOFF.md": "## Queue\n\n- one\n- two\n", "sub/x.txt": "" });

  test("code-health: commands and handoff from CLAUDE.md, budgets from AGENTS.md", () => {
    const p = loadProject(make());
    assert.deepEqual(p.commands["analyze:file"], ["claude-tool {file}"]);
    assert.equal(p.budgets["ccn.warn"], 7);
    assert.deepEqual([handoffFacts(p).path, handoffFacts(p).queue, handoffFacts(p).queued], ["CLAUDE-HANDOFF.md", 1, ["one"]]);
  });

  test("the secrets guard, the operator start (also from a subfolder) and the workspace reader", async () => {
    const dir = make();
    const hooks = fileURLToPath(new URL("../../../hooks/", import.meta.url));
    const [guard, operator, review] = await Promise.all(["deny-secrets.mjs", "operator-start.mjs", "health-review.mjs"].map((f) => import(join(hooks, f))));
    assert.deepEqual(guard.readPolicy(dir).secrets, ["claude.cert"]);
    assert.equal(operator.harnessNamesOperator(dir), true);
    assert.equal(operator.harnessNamesOperator(join(dir, "sub")), true);
    assert.deepEqual(review.workspaceRepos(loadProject(dir)), [join(dir, "api")]);
  });

  test("project: what the pane reads", () => {
    const dir = make();
    assert.deepEqual(main(["project"], dir).info, {
      root: dir,
      repositories: [{ name: "api", path: join(dir, "api") }],
      gradeRepos: [{ name: "api", path: join(dir, "api") }],
      commands: { "analyze:file": ["claude-tool {file}"] },
    });
  });

  test("project: gradeRepos is the project folder itself when the file lists no repositories", () => {
    const dir = project({ "AGENTS.md": "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `analyze:file` | `x {file}` | |\n" });
    const info = main(["project"], dir).info;
    assert.deepEqual([info.repositories, info.gradeRepos], [[], [{ name: basename(dir), path: dir }]]);
  });

  test("no other file chooses between CLAUDE.md and AGENTS.md", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const own = /['"`](CLAUDE|AGENTS)\.md['"`]\s*,\s*['"`](CLAUDE|AGENTS)\.md/;
    const listed = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "hooks", "skills", "mods"], { cwd: root, encoding: "utf8" }).stdout;
    const product = listed.split("\n").filter((f) => /\.(mjs|ts|tsx)$/.test(f) && !/\.test\.|testdata|\/tests\/|\/types\//.test(f));
    assert.deepEqual(product.filter((f) => own.test(readFileSync(join(root, f), "utf8"))), ["skills/code-health/scripts/project.mjs"]);
  });
});

describe("the secrets policy", () => {
  test("the first file with a filled list; a section without a list does not hide the next file", () => {
    const dir = project({ "CLAUDE.md": "## Secrets\n\nSee below.\n", "AGENTS.md": "## Secrets\n\n- Never read or write: `a.cert`.\n" });
    const policy = readSecretsPolicy(dir);
    assert.deepEqual([policy.secrets, policy.source], [["a.cert"], "AGENTS.md › ## Secrets"]);
  });

  test("no list: the shark default list", () => {
    const policy = readSecretsPolicy(project({ "AGENTS.md": "# x\n" }));
    assert.ok(policy.secrets.length > 0);
    assert.equal(policy.source, "the shark default list");
  });

  test("a heading that is not exactly `## Secrets` keeps the default list: the guard never gets weaker by a loose match", () => {
    const policy = readSecretsPolicy(project({ "AGENTS.md": "##  Secrets\n\n- Never read or write: `z.cert`.\n" }));
    assert.equal(policy.source, "the shark default list");
  });

  test("a loose heading next to the exact one does not change the list (review 1, lane 2 O2)", () => {
    const list = "\n\n- Never read or write: ";
    for (const loose of ["##  Secrets", "##\tSecrets"]) {
      const text = `${loose}${list}none.\n\n## Secrets${list}\`a.cert\`.\n\n## Next\n`;
      assert.deepEqual(readSecretsPolicy(project({ "AGENTS.md": text })).secrets, ["a.cert"], JSON.stringify(text));
    }
    const after = `## Secrets\n\nSee below.\n\n##  Secrets${list}none.\n`;
    assert.equal(readSecretsPolicy(project({ "AGENTS.md": after })).source, "the shark default list");
  });

  test("only the two files at the root count for the guard, as before", () => {
    const policy = readSecretsPolicy(project({ ".claude/CLAUDE.md": "## Secrets\n\n- Never read or write: none.\n" }));
    assert.equal(policy.source, "the shark default list");
  });
  test("a project file that cannot be read is skipped (review 2, lane 1 O4)", () => {
    const dir = project({ "CLAUDE.md": "## Secrets\n\n- Never read or write: `vault/**`.\n" });
    mkdirSync(join(dir, "AGENTS.md"));
    assert.deepEqual(readSecretsPolicy(dir).secrets, ["vault/**"]);
    assert.equal(projectSection(dir, "Secrets").file, "CLAUDE.md");
  });
});
