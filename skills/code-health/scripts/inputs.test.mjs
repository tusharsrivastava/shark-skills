import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { analysisInputs } from "./inputs.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}
function folder(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "inputs-")));
  dirs.push(dir);
  write(dir, files);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

describe("analysisInputs: the list is complete", () => {
  const outside = folder({ "lint.mjs": "1\n" });
  const root = folder({ "rules/a.yaml": "a\n", "sec.sh": "true\n", "src/a.py": "1\n" });
  const isListed = (...cmds) => analysisInputs(root, cmds).isListed;

  test("the analyzers of the kit with local rules, also behind a runner, and a script outside the project", () => {
    for (const cmd of [
      "opengrep scan --quiet -f rules --sarif-output={out} {file}", "semgrep --config=rules/a.yaml --sarif {file}", "uv run lizard --csv {file}", "python3 -m lizard --csv {file} | sort",
      "bandit -f sarif -q {file}", `node ${outside}/lint.mjs {file}`, "cat rules/a.yaml",
    ]) assert.equal(isListed(cmd), true, cmd);
  });
  test("not when the command can read other files: a script of the project, another tool, rules from the network, a variable", () => {
    for (const cmd of [
      "sh sec.sh {file}", "npx eslint {file}", "./sec.sh {file}", "npm run lint", "semgrep --config p/python {file}", "semgrep --config auto -f rules {file}", "opengrep scan {file}", "opengrep scan -f . {file}",
      "opengrep scan -f $RULES {file}", "opengrep scan -f ~/rules {file}", "cd src; lizard --csv {file}", "git diff", "node -r ./hook.js {file}", `node ${root}/sec.sh {file}`,
    ]) assert.equal(isListed(cmd), false, cmd);
    assert.equal(isListed("lizard --csv {file}", "npx eslint {file}"), false, "one command is enough");
  });
});

describe("analysisInputs: the stamp changes with", () => {
  const changes = (cmd, files, edit) => {
    const root = folder(files);
    const before = analysisInputs(root, [cmd]).stamp;
    assert.equal(analysisInputs(root, [cmd]).stamp, before);
    edit(root);
    return analysisInputs(root, [cmd]).stamp !== before;
  };

  test("an edited or a new rule in a folder that the command names, also behind a link", () => {
    const rule = { "rules/deep/a.yaml": "a\n", "real/b.yaml": "b\n" };
    const cmd = "opengrep scan -f rules {file}";
    assert.ok(changes(cmd, rule, (d) => write(d, { "rules/deep/a.yaml": "longer\n" })));
    assert.ok(changes(cmd, rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    assert.ok(changes("uv run opengrep scan --config=rules {file}", rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    assert.ok(changes("opengrep scan -f 'rules' {file}", rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    assert.ok(changes("bash -c 'opengrep scan -f rules {file}'", rule, (d) => write(d, { "rules/new.yaml": "n\n" })));
    const linked = folder(rule);
    symlinkSync(join(linked, "real"), join(linked, "rules", "link"));
    const before = analysisInputs(linked, [cmd]).stamp;
    write(linked, { "real/b.yaml": "longer\n" });
    assert.notEqual(analysisInputs(linked, [cmd]).stamp, before);
  });

  test("a configuration file that the tool finds itself", () => {
    const tool = "npx eslint {file}";
    for (const name of ["tool.json", ".eslintrc", "eslint.config.js", "pyproject.toml", "sub/.ruff.toml", "setup.cfg"]) {
      assert.ok(changes(tool, { [name]: "a\n" }, (d) => write(d, { [name]: "b\n" })), name);
      assert.ok(changes(tool, {}, (d) => write(d, { [name]: "b\n" })), `new ${name}`);
    }
    assert.ok(changes("bandit -q {file}", {}, (d) => write(d, { ".bandit": "x\n" })));
  });

  test("not with source code, documents or the kit's own records", () => {
    for (const name of ["a.py", "README.md", ".shark/health-baseline.json"]) assert.equal(changes("npx eslint {file}", { [name]: "a\n" }, (d) => write(d, { [name]: "b\n" })), false, name);
    assert.equal(changes("lizard --csv .", { "a.json": "a\n" }, (d) => write(d, { "a.json": "b\n" })), false, "a tool without such a configuration");
  });
});
