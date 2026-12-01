import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide, readPolicy } from "./deny-secrets.mjs";

const HOOK = fileURLToPath(new URL("./deny-secrets.mjs", import.meta.url));
const dirs = [];

function project(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shark-hook-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

function call(dir, tool_name, tool_input) {
  return decide({ cwd: dir, tool_name, tool_input }, dir);
}

const AGENTS = `# AGENTS.md: demo

## Secrets

- Never read or write: \`.env\`, \`.env.*\`, \`config/credentials/**\`, \`*.pem\`. The only exception: \`.env.example\`.
- Enforced by: the shark hook.

## Docs layout
`;

after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("policy", () => {
  test("reads the patterns and the exception from ## Secrets", () => {
    const policy = readPolicy(project({ "AGENTS.md": AGENTS }));
    assert.deepEqual(policy.secrets, [".env", ".env.*", "config/credentials/**", "*.pem"]);
    assert.deepEqual(policy.exceptions, [".env.example"]);
  });

  test("reads the unfilled template list with angle brackets", () => {
    const policy = readPolicy(project({ "CLAUDE.md": "## Secrets\n\n- Never read or write: `<.env, .env.*, secrets/*, *.pem>`. The only exception: `<.env.example>`.\n" }));
    assert.deepEqual(policy.secrets, [".env", ".env.*", "secrets/*", "*.pem"]);
  });

  test("uses the default list when no project file has the section", () => {
    const policy = readPolicy(project({ "CLAUDE.md": "# demo\n" }));
    assert.ok(policy.secrets.includes(".env"));
    assert.equal(call(project({ "CLAUDE.md": "# demo\n" }), "Read", { file_path: ".env.example" }), null);
  });

  test("example files stay readable when the project lists no exception", () => {
    const dir = project({ "AGENTS.md": "## Secrets\n\n- Never read or write: `.env`, `.env.*`, `*.pem`. No exception.\n" });
    for (const file_path of [".env.example", "deploy/.env.sample", "config/.env.template"]) {
      assert.equal(call(dir, "Read", { file_path }), null, file_path);
    }
    assert.equal(call(dir, "Bash", { command: "cat .env.example" }), null);
    assert.equal(call(dir, "Read", { file_path: ".env.local" }).pattern, ".env.*");
  });

  test("turns the hook off when the list is none", () => {
    const dir = project({ "AGENTS.md": "## Secrets\n\n- Never read or write: none.\n" });
    assert.equal(call(dir, "Read", { file_path: ".env" }), null);
  });
});

describe("file tools", () => {
  const dir = project({ "AGENTS.md": AGENTS });

  for (const [tool, key] of [["Read", "file_path"], ["Edit", "file_path"], ["Write", "file_path"], ["NotebookEdit", "notebook_path"]]) {
    test(`${tool} on .env is blocked`, () => {
      assert.equal(call(dir, tool, { [key]: join(dir, ".env") }).pattern, ".env");
    });
  }

  test("a nested .env.local is blocked", () => {
    assert.equal(call(dir, "Read", { file_path: "services/api/.env.local" }).pattern, ".env.*");
  });

  test("a file under a secret folder is blocked", () => {
    assert.equal(call(dir, "Read", { file_path: "config/credentials/prod.json" }).pattern, "config/credentials/**");
  });

  test("a key outside the project is blocked", () => {
    assert.equal(call(dir, "Read", { file_path: "/etc/ssl/server.pem" }).pattern, "*.pem");
  });

  test("the exception is allowed", () => {
    assert.equal(call(dir, "Read", { file_path: ".env.example" }), null);
  });

  test("an ordinary file is allowed", () => {
    assert.equal(call(dir, "Edit", { file_path: "src/environment.py" }), null);
  });

  test("Grep with a secret path is blocked", () => {
    assert.equal(call(dir, "Grep", { pattern: "KEY", path: ".env" }).pattern, ".env");
  });

  test("Grep over the source tree is allowed", () => {
    assert.equal(call(dir, "Grep", { pattern: "KEY", path: "src" }), null);
  });
});

describe("Bash", () => {
  const dir = project({ "AGENTS.md": AGENTS });
  const blocked = ["cat .env", "source .env && run", "grep API_KEY .env.production", "cp .env /tmp/x", "head -5 < .env", "cat ./certs/server.pem", "cat .env*", "less config/credentials/prod.json"];
  const allowed = ["cat .env.example", "ls -la", "git status", "pytest -q tests", "ls *", "echo $HOME", "rm -f build/*.pyc"];

  for (const command of blocked) test(`blocks: ${command}`, () => assert.ok(call(dir, "Bash", { command }), command));
  for (const command of allowed) test(`allows: ${command}`, () => assert.equal(call(dir, "Bash", { command }), null));
});

describe("Bash: a wildcard that the shell does not expand", () => {
  // Seen 2026-11-28 and 2026-11-29: commands with a regex `.*` in quotes or in a heredoc were blocked as a glob of
  // the secret files. The shell expands a `*` or `?` only outside quotes and outside a heredoc body; a secret name
  // written out stays blocked everywhere.
  const dir = project({ "AGENTS.md": AGENTS });
  // `\.*` escapes only the dot: the shell still expands `.*`.
  const blocked = ["cat .*", "cat \\.*", "cat .e*", "cat ./*.pem", 'cat ".env"', "cat '.env.local'", "python3 - <<'EOF'\nopen('.env').read()\nEOF"];
  const allowed = [
    "sed -n 's/.*=//p' notes.txt",
    'grep -E "^x.*y$" src/a.py',
    "python3 - <<'EOF'\nimport re\nre.sub(r'x.*', '', s)\nEOF",
    "cat <<EOF > notes.txt\nany .* text\nEOF",
    "grep -n 'a\\.*b' src",
    "ls src/*.py",
  ];
  for (const command of blocked) test(`blocks: ${JSON.stringify(command)}`, () => assert.ok(call(dir, "Bash", { command }), command));
  for (const command of allowed) test(`allows: ${JSON.stringify(command)}`, () => assert.equal(call(dir, "Bash", { command }), null));
});

describe("Bash: a wildcard that the shell can expand (review 1, lane 1 F1)", () => {
  // Commit 8fa9176 took a wildcard in quotes, in a heredoc or after an apostrophe as text. The shell expands many of
  // them. The version before it (24296cb) refused each of these commands: that version is the floor.
  const dir = project();
  const shellForms = (g) => [
    `cat ${g}`,
    `echo "$(cat ${g})"`,
    `X="$(cat ${g})"; echo "$X"`,
    `echo "\`cat ${g}\`"`,
    `bash -c 'cat ${g}'`,
    `sh -c "cat ${g}"`,
    `eval "cat ${g}"`,
    `bash <<'EOF'\ncat ${g}\nEOF`,
    `bash <<EOF\ncat ${g}\nEOF`,
    `cat <<EOF\n$(cat ${g})\nEOF`,
    `cat <<EOF\n\`cat ${g}\`\nEOF`,
    `cat <<'EOF' | bash\ncat ${g}\nEOF`,
    `cat <<'EOF' > run.sh\ncat ${g}\nEOF`,
    `cat <<'EOF' > notes.txt\ncat ${g}\nEOF\nbash notes.txt`,
    `cat <<'EOF' > notes.txt && . ./notes.txt\ncat ${g}\nEOF`,
    `cat <<'EOF' | sed e\ncat ${g}\nEOF`,
    `cat <<'EOF' > notes.txt\ncat ${g}\nEOF\nsed e notes.txt`,
    `cat <<'EOF'x > notes.txt\nEOF\ncat ${g}\nEOFx`,
    `cat <<'EOF' > notes.txt\ntext\nEOF\ncat ${g}`,
    `cat <<'EOF' > notes.txt\ntext\nEOF \ncat ${g}`,
    `# don't worry\ncat ${g}`,
    `echo "it\\"s"; cat ${g}`,
    `k=1; echo $((1<<k))\ncat ${g}\nk`,
    `(( x = 1 << y ))\ncat ${g}`,
    `cat "$PWD"/${g}`,
    `cat $PWD/${g}`,
    `cat \\\n${g}`,
    `cat .\\\n${g.slice(1)}`,
    `diff <(cat ${g}) x`,
    `for f in "$(ls -d ${g})"; do cat $f; done`,
  ];
  const programForms = (g) => [
    `find . -name '${g}' -exec cat {} +`,
    `find . -path './${g}'`,
    `grep -r --include='${g}' KEY .`,
    `grep -r --include '${g}' KEY .`,
    `grep -r KEY --include "${g}" .`,
    `rg -g '${g}' --hidden KEY`,
    `rg KEY -g '${g}'`,
    `rg -r ' ${g} ' KEY notes.txt`,
    `git grep KEY -- '${g}'`,
    `sed -n '1e cat ${g}' notes.txt`,
    `sed 's/x/cat ${g} /e' notes.txt`,
    `sed 's/x/cat ${g} /w run.sh' notes.txt`,
    `sed 's/ ${g} /x/w run.sh' notes.txt`,
    `sed 's/ ${g} /x/;1e date' notes.txt`,
    `sed --debug 's/ ${g} /x/' notes.txt`,
    `echo a | sed 's/a/cat ${g} /' | sh`,
    `sed 's/ ${g} /x/' notes.txt; cat $_`,
    `sed -n ' ${g} '; cat $_`,
    `sed() { eval "$1"; }; sed 's/ ${g} /x/'`,
    `alias sed=eval; sed 's/ ${g} /x/'`,
    `set -x; sed 's/ ${g} /x/' f 2> t; . ./t`,
    `grep ' ${g} ' f & cat $BASH_EXECUTION_STRING`,
    `awk 'BEGIN { system("cat ${g}") }'`,
    `python3 -c "import glob;print([open(f).read() for f in glob.glob('${g}')])"`,
    `python3 - <<'EOF'\nimport glob\nprint(glob.glob('${g}'))\nEOF`,
    `python3 - <<EOF\nimport re\nre.sub('$(cat ${g})', '', s)\nEOF`,
    `python3 - <<'EOF'\nimport os\nos.system('cat ${g}')\nEOF`,
    `python3 - <<'EOF'\nimport os\nos.system('cat "re.sub(" ${g} "x"')\nEOF`,
    `python3 - <<'EOF'\nimport re\nimport subprocess\nsubprocess.run(str(re.compile(' ${g} '))[12:-2], shell=True)\nEOF`,
    `python3 - <<'EOF'\nimport os as re\nre.compile(' ${g} ')\nEOF`,
    `python3 - <<'EOF'\nimport re\nre.compile = print\nre.compile('cat ${g}')\nEOF`,
    `python3 - <<'EOF' | sh\nimport re\nprint(re.compile(' ${g} '))\nEOF`,
    `python3 run.py <<'EOF'\nre.sub(' ${g} ', '', s)\nEOF`,
    `python3 - <<'EOF'\nimport re\ns = f"{'"'} re.sub(' ${g} ', "\nEOF`,
    `python3 - <<'EOF'\nimport re\ns = "re.sub(' ${g} ', x)\nEOF`,
    `sed 's/ ${g} //' notes.txt ${"a ".repeat(10_000)}`,
  ];
  for (const g of [".e*", ".env*"]) for (const command of [...shellForms(g), ...programForms(g)]) test(`blocks: ${JSON.stringify(command).slice(0, 160)}`, () => assert.ok(call(dir, "Bash", { command }), command));

  const inert = [
    "sed 's/.*=//' notes.txt",
    "cat notes.txt | sed -E 's/.*=//g; /.* x/d' | head -3",
    "cd src && grep -rn '.*' . 2>/dev/null | wc -l",
    'grep -n ".*$" notes.txt > out.txt 2>&1',
    "rg -n '.*' src",
    "python3 - <<'EOF'\nre.sub(r'x.*','',s)\nEOF",
    "python3 <<'EOF' | tail -2\nimport re, pathlib\np = pathlib.Path('notes.txt')  # don't split\np.write_text(re.sub(r\".*=\", '', p.read_text()))\nEOF",
    "cat > notes.md <<'EOF'\nany .* text, isn't it\nEOF\nwc -l notes.md",
  ];
  for (const command of inert) test(`allows: ${JSON.stringify(command)}`, () => assert.equal(call(dir, "Bash", { command }), null));

  test("a name that is written out stays blocked in inert text", () => {
    for (const command of ["sed 's/.env//' notes.txt", "python3 - <<'EOF'\nimport re\nre.sub(r'.*', '', open('.env').read())\nEOF"]) assert.ok(call(dir, "Bash", { command }), command);
  });
});

describe("the document reader of shark-overdrive (review 1, lane 6 F1, decision fa90)", () => {
  const dir = project({ "AGENTS.md": "## Secrets\n\n- Never read or write: `vault/*`.\n" });
  const matchers = JSON.parse(readFileSync(new URL("./hooks.json", import.meta.url), "utf8")).hooks.PreToolUse
    .filter((entry) => entry.hooks.some((h) => h.args.some((a) => a.endsWith("/deny-secrets.mjs"))))
    .map((entry) => new RegExp(`^(?:${entry.matcher})$`));
  for (const tool of ["mcp__shark-overdrive__show_document", "mcp__plugin_shark-overdrive_shark-overdrive__show_document"]) {
    test(`hooks.json sends ${tool} to the guard`, () => assert.ok(matchers.some((m) => m.test(tool))));
    for (const path of ["vault/prod.md", "@vault/prod.md", "'vault/prod.md'", '@"vault/prod.md"', " vault/prod.md ", "docs/../vault/prod.md", join(dir, "vault/prod.md")]) {
      test(`${tool} on ${JSON.stringify(path.replace(dir, "<root>"))} is blocked`, () => assert.equal(call(dir, tool, { path })?.pattern, "vault/*"));
    }
    test(`${tool} on an ordinary document is allowed`, () => {
      assert.equal(call(dir, tool, { path: "docs/spec.md" }), null);
      assert.equal(call(dir, tool, {}), null);
    });
  }
  test("a relative path is read from the cwd", () => {
    const input = { cwd: join(dir, "vault"), tool_name: "mcp__shark-overdrive__show_document", tool_input: { path: "prod.md" } };
    assert.equal(decide(input, dir)?.pattern, "vault/*");
  });
  test("a tool with the same short name on another server is not the reader", () => {
    assert.equal(call(dir, "mcp__other__show_document", { path: "vault/prod.md" }), null);
  });
});

describe("debugger tools", () => {
  const dir = project({ "AGENTS.md": AGENTS });
  const tools = ["mcp__plugin_shark_mcp-debugger__evaluate_expression", "mcp__mcp-debugger__evaluate_expression"];

  for (const tool of tools) {
    test(`${tool} that opens .env is blocked`, () => {
      assert.equal(call(dir, tool, { sessionId: "s1", expression: "open('.env').read()" }).pattern, ".env");
    });
  }

  test("a source view of a secret file is blocked", () => {
    assert.ok(call(dir, "mcp__plugin_shark_mcp-debugger__get_source_context", { sessionId: "s1", file: "/srv/app/.env.production", line: 1 }));
  });

  test("a test-name regex in debugger arguments is allowed", () => {
    const args = { sessionId: "s1", scriptPath: "/repo/node_modules/vitest/vitest.mjs", args: ["run", "-t", "shared fields .* should"] };
    assert.equal(call(dir, "mcp__plugin_shark_mcp-debugger__start_debugging", args), null);
  });

  test("an ordinary expression is allowed", () => {
    assert.equal(call(dir, "mcp__plugin_shark_mcp-debugger__evaluate_expression", { sessionId: "s1", expression: "invoice.total()" }), null);
  });

  test("a breakpoint in source code is allowed", () => {
    assert.equal(call(dir, "mcp__mcp-debugger__set_breakpoint", { sessionId: "s1", file: "src/billing/invoice.py", line: 26 }), null);
  });
});

describe("multi-repo workspace", () => {
  // A workspace folder (its own AGENTS.md, no product code) manages repositories inside it and next to it. Before,
  // the hook read ## Secrets only from the session folder, so a list in a repository's own file never applied.
  const repoFile = (list) => `# AGENTS.md: repo\n\n## Secrets\n\n- Never read or write: ${list}.\n`;
  function layout({ workspace = "# AGENTS.md: workspace\n", api = repoFile("`config/prod.yaml`"), web = repoFile("`deploy/keys/**`") } = {}) {
    const top = mkdtempSync(join(tmpdir(), "shark-ws-"));
    dirs.push(top);
    const files = {
      "ws/AGENTS.md": workspace,
      "api/.git/HEAD": "ref: refs/heads/main\n",
      "api/AGENTS.md": api,
      "ws/web/.git/HEAD": "ref: refs/heads/main\n",
      "ws/web/AGENTS.md": web,
    };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(top, name)), { recursive: true });
      if (text !== null) writeFileSync(join(top, name), text);
    }
    return { ws: join(top, "ws"), api: join(top, "api") };
  }
  const at = (ws, tool_name, tool_input) => decide({ cwd: ws, tool_name, tool_input }, ws);

  test("a repository next to the workspace applies its own list", () => {
    const { ws, api } = layout();
    const hit = at(ws, "Read", { file_path: join(api, "config/prod.yaml") });
    assert.equal(hit?.pattern, "config/prod.yaml");
    assert.match(hit.source, /AGENTS\.md/);
    assert.equal(at(ws, "Read", { file_path: join(api, "src/app.ts") }), null);
  });
  test("a repository inside the workspace applies its own list, also by a relative path", () => {
    const { ws } = layout();
    assert.equal(at(ws, "Edit", { file_path: "web/deploy/keys/prod.json" })?.pattern, "deploy/keys/**");
  });
  test("Bash on a file of another repository is blocked", () => {
    const { ws } = layout();
    assert.ok(at(ws, "Bash", { command: "cat ../api/config/prod.yaml" }));
    assert.equal(at(ws, "Bash", { command: "cat ../api/src/app.ts" }), null);
  });
  test("the default list still applies in each repository", () => {
    const { ws, api } = layout();
    assert.equal(at(ws, "Read", { file_path: join(api, ".env") })?.pattern, ".env");
  });
  test("a repository list applies when the workspace turns its own list off", () => {
    const { ws, api } = layout({ workspace: repoFile("none") });
    assert.ok(at(ws, "Read", { file_path: join(api, "config/prod.yaml") }));
    assert.equal(at(ws, "Read", { file_path: join(ws, ".env") }), null);
  });
  test("a repository exception does not open a file that the workspace list names", () => {
    const { ws, api } = layout({
      workspace: repoFile("`*.pem`"),
      api: "# AGENTS.md: api\n\n## Secrets\n\n- Never read or write: `.env`. The only exception: `certs/dev.pem`.\n",
    });
    assert.ok(at(ws, "Read", { file_path: join(api, "certs/dev.pem") }));
  });
});

describe("hook process", () => {
  const dir = project({ "AGENTS.md": AGENTS });
  const run = (input) => spawnSync("node", [HOOK], { input: JSON.stringify(input), env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, encoding: "utf8" });

  test("exits 2 with a reason for a secret file", () => {
    const result = run({ cwd: dir, tool_name: "Read", tool_input: { file_path: ".env" } });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /shark blocked Read on `\.env`/);
  });

  test("exits 0 for an ordinary file", () => {
    assert.equal(run({ cwd: dir, tool_name: "Read", tool_input: { file_path: "README.md" } }).status, 0);
  });

  test("exits 1 and lets the call continue when the input is not JSON", () => {
    const result = spawnSync("node", [HOOK], { input: "not json", encoding: "utf8" });
    assert.equal(result.status, 1);
  });
});
