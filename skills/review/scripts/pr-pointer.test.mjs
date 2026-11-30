import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { findWorkspace } from "../../code-health/scripts/project.mjs";
import { checkPointer, parsePointer, resolvePointer } from "./pr-pointer.mjs";

const pointer = (rows) => `# PR pointer\n\n| Key | Value |\n| --- | --- |\n${rows.join("\n")}\n`;
const GH = [
  "| `host` | github |",
  "| `via` | cli |",
  "| `post` | ask |",
  "| `pr:view` | `gh pr view {pr} --json number,title,body,baseRefName,headRefName,url` |",
  "| `pr:diff` | `gh pr diff {pr}` |",
  "| `pr:post` | `gh pr review {pr} --comment --body-file {file}` |",
];

describe("parsePointer and checkPointer", () => {
  test("a gh pointer is valid", () => {
    const p = parsePointer(pointer(GH));
    assert.equal(p.via, "cli");
    assert.equal(p.keys["pr:post"], "gh pr review {pr} --comment --body-file {file}");
    assert.deepEqual(checkPointer(p), []);
  });

  test("cli needs the three keys", () => {
    const p = parsePointer(pointer(["| `via` | cli |", "| `post` | ask |"]));
    assert.equal(checkPointer(p).filter((x) => x.includes("needs the key")).length, 3);
  });

  test("an approve command needs approve: allow, and merge is never allowed", () => {
    const rows = GH.map((r) => r.replace("--comment", "--approve"));
    assert.ok(checkPointer(parsePointer(pointer(rows))).some((x) => x.includes("requests changes on the host")));
    assert.deepEqual(checkPointer(parsePointer(pointer([...rows, "| `approve` | allow |"]))), []);
    const merge = [...GH, "| `pr:land` | `gh pr merge {pr}` |"];
    assert.ok(checkPointer(parsePointer(pointer(merge))).some((x) => x.includes("never does that")));
  });

  test("a request-changes state, a short approve flag and an MCP merge tool are refused", () => {
    const bad = (row) => checkPointer(parsePointer(pointer([...GH, row])));
    assert.ok(bad("| `pr:rc` | `gh pr review {pr} --request-changes --body-file {file}` |").some((x) => x.includes("approves")));
    assert.ok(bad("| `pr:rc2` | `gh pr review {pr} -r --body-file {file}` |").some((x) => x.includes("approves")));
    assert.ok(bad("| `pr:ok` | `gh pr review {pr} -a` |").some((x) => x.includes("approves")));
    assert.ok(bad("| `mcp:land` | `mcp__github__merge_pull_request` |").some((x) => x.includes("never does that")));
    assert.ok(bad("| `mcp:ok` | `mcp__github__approve_pull_request` |").some((x) => x.includes("approves")));
    assert.deepEqual(bad("| `pr:c` | `gh pr review {pr} -c --body-file {file}` |"), []);
    const allowed = pointer([...GH, "| `approve` | allow |", "| `pr:rc` | `gh pr review {pr} --request-changes` |"]);
    assert.deepEqual(checkPointer(parsePointer(allowed)), []);
  });

  test("a pipe in a command is written as an escaped bar and is read as a bar", () => {
    const p = parsePointer(pointer(["| `pr:comments` | `gh pr view {pr} --json comments \\| jq .` |"]));
    assert.equal(p.keys["pr:comments"], "gh pr view {pr} --json comments | jq .");
  });

  test("manual posts nothing, and an unknown placeholder is a problem", () => {
    assert.ok(checkPointer(parsePointer(pointer(["| `via` | manual |", "| `post` | ask |"]))).some((x) => x.includes('set post to "never"')));
    assert.ok(checkPointer(parsePointer(pointer([...GH, "| `pr:extra` | `gh pr view {number}` |"]))).some((x) => x.includes("{number}")));
  });

  test("the out folder keeps its case", () => {
    assert.equal(parsePointer(pointer(["| `out` | `Reviews/Shark` |"])).out, "Reviews/Shark");
  });
});

describe("resolvePointer", () => {
  const ws = () => {
    const root = mkdtempSync(join(tmpdir(), "pr-pointer-"));
    writeFileSync(join(root, "AGENTS.md"), "# AGENTS.md: ws\n\n## Repositories\n\n| Name | Path | Remote | Role |\n");
    const repo = join(root, "api");
    mkdirSync(repo);
    return { root, repo };
  };

  test("the default is manual, post never", () => {
    const { repo } = ws();
    const p = resolvePointer({ repo, workspace: null });
    assert.equal(p.source, "default");
    assert.equal(p.via, "manual");
  });

  test("the repository pointer wins over the workspace pointer", () => {
    const { root, repo } = ws();
    assert.equal(findWorkspace(repo), root);
    mkdirSync(join(root, ".shark", "local"), { recursive: true });
    writeFileSync(join(root, ".shark", "local", "pr.md"), pointer(GH));
    assert.equal(resolvePointer({ repo }).source, join(root, ".shark", "local", "pr.md"));
    mkdirSync(join(repo, ".shark", "local"), { recursive: true });
    writeFileSync(join(repo, ".shark", "local", "pr.md"), pointer(["| `via` | manual |"]));
    const p = resolvePointer({ repo });
    assert.equal(p.source, join(repo, ".shark", "local", "pr.md"));
    assert.equal(p.via, "manual");
  });
});

// Owner decision D-20261129-e17a: the review files stay in a folder that git ignores, and go when the review ends.
describe("the out folder is ignored by git", () => {
  const gitRepo = (ignore) => {
    const repo = mkdtempSync(join(tmpdir(), "pr-pointer-git-"));
    spawnSync("git", ["init", "-q"], { cwd: repo });
    if (ignore) writeFileSync(join(repo, ".gitignore"), ignore);
    return repo;
  };

  test("an out folder that git does not ignore is a problem", () => {
    const p = resolvePointer({ repo: gitRepo(null), workspace: null });
    assert.ok(p.problems.some((x) => x.includes(".shark/local/reviews") && x.includes(".gitignore")));
  });

  test("an ignored out folder is no problem", () => {
    assert.deepEqual(resolvePointer({ repo: gitRepo(".shark/local/\n"), workspace: null }).problems, []);
  });
});
