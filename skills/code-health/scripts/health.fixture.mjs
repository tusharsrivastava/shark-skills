// The repositories and helpers that the health tests share. Each distinct repository is built one time and then copied.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export const SCRIPT = fileURLToPath(new URL("./health.mjs", import.meta.url));
export const SAST = fileURLToPath(new URL("./testdata/fake-sast.mjs", import.meta.url));
export const LIZ = fileURLToPath(new URL("./testdata/fake-lizard.mjs", import.meta.url));
export const DEPCRUISE = fileURLToPath(new URL("./testdata/fake-depcruise.mjs", import.meta.url));
export const LINT_IMPORTS = fileURLToPath(new URL("./testdata/fake-lint-imports.mjs", import.meta.url));
export const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const newDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "health-test-"));
  dirs.push(dir);
  return dir;
};

export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export function agents({ file = true, budgets = "" } = {}) {
  const row = file ? `| \`analyze:file\` | \`node ${SAST} {file}\` and \`node ${LIZ} {file}\` | under 2 s |\n` : "";
  return `# AGENTS.md: demo\n\n## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`gate:fast\` | \`pytest\` | |\n${row}\n${budgets}\n## Invariants\n`;
}

// A complete project: every dimension has a check. Without it the grade is at most C (D-20261130-e1c0).
export const NO_BREAKS = `echo '{"version":"2.1.0","runs":[]}'`;
export const rows = (more = "") => ({ "AGENTS.local.md": `## Commands\n\n| Key | Command | Limit or note |\n| --- | --- | --- |\n| \`arch:check\` | \`${NO_BREAKS}\` | |\n${more}` });
export const ARCH_OK = rows();

function build(files, opts) {
  const dir = newDir();
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "maintenance.auto", "false");
  write(dir, { "AGENTS.md": agents(opts), ...files });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

const built = new Map();

/** A repository with one commit: `AGENTS.md` from `agents(opts)`, and the files. */
export function repo(files, opts) {
  const key = JSON.stringify([files, opts]);
  if (!built.has(key)) built.set(key, build(files, opts));
  const dir = newDir();
  cpSync(built.get(key), dir, { recursive: true });
  git(dir, "update-index", "-q", "--refresh"); // the copied files have new inodes
  return dir;
}

export function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

export const SAFE = `def find(db, customer_id):\n    return db.execute("SELECT * FROM c WHERE id = ?", (customer_id,))\n`;
export const UNSAFE = `def find(db, customer_id):\n    return db.execute("SELECT * FROM c WHERE id = " + customer_id)\n`;
export const LEGACY = `def old(db, x):\n    return db.execute("SELECT 1 WHERE x = " + x)\n\n`;
export const branches = (name, n) => `def ${name}(a):\n${Array.from({ length: n }, (_, i) => `    if a == ${i}:\n        return ${i}\n`).join("")}    return -1\n`;

export const dimOf = (g, name) => g.dimensions.find((d) => d.name === name);
export const withCrash = (run) => {
  process.env.FAKE_SAST_CRASH = "1";
  try {
    return run();
  } finally {
    delete process.env.FAKE_SAST_CRASH;
  }
};
