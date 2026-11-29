#!/usr/bin/env node
/**
 * Makes and removes the review tree of shark:review. The reviewer works only in this tree, so the tree of the
 * user is never touched.
 *
 * Usage:
 *   review-tree.mjs create [--root <repository>] [--head <ref>] [--link <path,path>]   print the tree as JSON
 *   review-tree.mjs remove <tree path> [--root <repository>]
 *
 * `create` makes a shared clone of the repository at the head, in a new folder of the temporary directory (one folder
 * for each call, so two reviews of one repository never meet). The clone only reads the `.git` folder of the user, so
 * it works also when that folder is read-only (a sandbox), and it has the same branch and tag names. When the working tree of the repository has uncommitted
 * work (changed, deleted or untracked files), it copies that work into the review tree and makes one snapshot commit
 * there. Then HEAD of the review tree holds the change, and `review-gate.mjs` and `test-bite.mjs` read it as
 * `<base>...HEAD`. The commit exists only in the review tree. `--link` links ignored folders (`.venv`,
 * `node_modules`) from the repository.
 *
 * Exit codes: 0 success; 1 the operation failed; 2 a usage error.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const IDENTITY = ["-c", "user.name=shark-review", "-c", "user.email=shark-review@localhost"];

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || "").trim()}`);
  return r.stdout;
}

/**
 * Lists the uncommitted work of a repository against HEAD.
 *
 * @param {string} root The repository.
 * @returns {{ copy: string[], remove: string[] }} Files to copy (changed, added, untracked) and files that are deleted.
 */
export function uncommitted(root) {
  const copy = [];
  const remove = [];
  for (const line of git(["diff", "--name-status", "--no-renames", "HEAD"], root).split("\n").filter(Boolean)) {
    const [status, path] = line.split("\t");
    (status[0] === "D" ? remove : copy).push(path);
  }
  copy.push(...git(["ls-files", "--others", "--exclude-standard"], root).split("\n").filter(Boolean));
  return { copy, remove };
}

/**
 * Makes a review tree.
 *
 * @param {string} root The repository.
 * @param {{ head?: string, link?: string[], id?: string }} options The head ref, the folders to link, and a folder name.
 * @returns {{ path: string, head: string, snapshot: boolean }} The tree, its HEAD sha, and whether a snapshot commit
 *   holds uncommitted work.
 */
export function create(root, { head = "HEAD", link = [], id } = {}) {
  const parent = mkdtempSync(join(tmpdir(), `review-${id ?? ""}`));
  const path = join(parent, "tree");
  const sha = git(["rev-parse", "--verify", `${head}^{commit}`], root).trim();
  git(["clone", "--quiet", "--shared", "--no-checkout", root, path], parent);
  git(["fetch", "--quiet", "--no-tags", "--update-head-ok", "origin", "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"], path);
  git(["checkout", "--detach", "--quiet", sha], path);
  linkFolders(root, path, link);
  const snapshot = head === "HEAD" && snapshotWork(root, path);
  return { path, head: git(["rev-parse", "HEAD"], path).trim(), snapshot };
}

/** Links the ignored folders (for example node_modules) from the repository into the tree. */
function linkFolders(root, path, link) {
  for (const p of link) if (existsSync(join(root, p)) && !existsSync(join(path, p))) symlinkSync(join(root, p), join(path, p));
}

/**
 * Copies the uncommitted work of the repository into the tree and commits it there, so that HEAD of the tree holds
 * the change. The commit is made with plumbing (write-tree, commit-tree): no commit hook runs on this throwaway
 * snapshot, and no hook is skipped by a flag. A symbolic link is copied as a link with its own target (a relative
 * target stays relative, so the copy never points into the tree of the user). Returns true when there was work to copy.
 */
function snapshotWork(root, path) {
  const work = uncommitted(root);
  if (work.copy.length + work.remove.length === 0) return false;
  for (const f of work.remove) rmSync(join(path, f), { force: true });
  for (const f of work.copy) {
    mkdirSync(dirname(join(path, f)), { recursive: true });
    cpSync(join(root, f), join(path, f), { recursive: true, verbatimSymlinks: true });
  }
  git(["add", "-A"], path);
  const tree = git(["write-tree"], path).trim();
  const commit = git([...IDENTITY, "commit-tree", tree, "-p", "HEAD", "-m", "review snapshot of the uncommitted work"], path).trim();
  git(["checkout", "--detach", "--quiet", commit], path);
  return true;
}

/**
 * Removes a review tree. The clone is its own folder, so the repository needs no change.
 *
 * @param {string} root The repository (kept for the command line; not used).
 * @param {string} path The tree that `create` made.
 * @returns {boolean} True when a tree was removed.
 */
export function remove(root, path) {
  const existed = existsSync(path);
  rmSync(dirname(path), { recursive: true, force: true });
  return existed;
}

function main(argv) {
  const [mode, ...rest] = argv;
  const opt = (name, fallback) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : fallback;
  };
  const root = resolve(opt("root", process.cwd()));
  try {
    if (mode === "create") {
      const link = (opt("link", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
      console.log(JSON.stringify(create(root, { head: opt("head", "HEAD"), link }), null, 2));
      return 0;
    }
    if (mode === "remove" && rest[0] && !rest[0].startsWith("--")) {
      console.log(remove(root, resolve(rest[0])) ? "review-tree: removed." : "review-tree: no such tree.");
      return 0;
    }
  } catch (e) {
    console.error(`review-tree: ${e.message}`);
    return 1;
  }
  console.error("usage: review-tree.mjs create [--root <dir>] [--head <ref>] [--link a,b]\n       review-tree.mjs remove <tree path> [--root <dir>]");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
