#!/usr/bin/env node
/**
 * Makes and removes the review tree of shark:review. The reviewer works only in this tree, so the tree of the
 * user is never touched.
 *
 * Usage:
 *   review-tree.mjs create [--root <repository>] [--head <ref>] [--link <path,path>]   print the tree as JSON
 *   review-tree.mjs remove <tree path> [--root <repository>]   only a tree that `create` made; exit 2 for any other path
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
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isMain } from "../../code-health/scripts/main.mjs";
import { LOCAL_FILES } from "../../code-health/scripts/health.mjs";
import { nameStatusZ, pathsZ } from "./git-paths.mjs";

const MARKER = ".shark-review-tree";
const MARKER_TEXT = "made by review-tree.mjs create\n";
const PARENT_NAME = /^review-[A-Za-z0-9_-]*[A-Za-z0-9]{6}$/;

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
  for (const { status, path } of nameStatusZ(git(["diff", "--name-status", "-z", "--no-renames", "HEAD"], root))) {
    (status === "D" ? remove : copy).push(path);
  }
  copy.push(...pathsZ(git(["ls-files", "--others", "--exclude-standard", "-z"], root)));
  return { copy, remove };
}

/**
 * Makes a review tree.
 *
 * @param {string} root The repository.
 * @param {{ head?: string, link?: string[], id?: string }} options The head ref, the folders to link, and a folder name.
 * @returns {{ path: string, head: string, snapshot: boolean, skipped: { path: string, reason: string }[] }} The tree,
 *   its HEAD sha, whether a snapshot commit holds uncommitted work, and the entries that the tree does not hold.
 */
export function create(root, { head = "HEAD", link = [], id } = {}) {
  const parent = mkdtempSync(join(tmpdir(), `review-${id ?? ""}`));
  const path = join(parent, "tree");
  try {
    writeFileSync(join(parent, MARKER), MARKER_TEXT);
    const sha = git(["rev-parse", "--verify", `${head}^{commit}`], root).trim();
    git(["clone", "--quiet", "--shared", "--no-checkout", root, path], parent);
    git(["fetch", "--quiet", "--no-tags", "--update-head-ok", "origin", "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"], path);
    git(["checkout", "--detach", "--quiet", sha], path);
    linkFolders(root, path, link);
    const work = head === "HEAD" ? snapshotWork(root, path) : { snapshot: false, skipped: [] };
    copyLocalFiles(root, path);
    return { path, head: git(["rev-parse", "HEAD"], path).trim(), snapshot: work.snapshot, skipped: work.skipped };
  } catch (err) {
    rmSync(parent, { recursive: true, force: true });
    throw err;
  }
}

/** Copies the rows of this machine (the LOCAL_FILES of health.mjs) after the snapshot, so that no commit holds them. */
function copyLocalFiles(root, path) {
  for (const f of LOCAL_FILES) {
    const from = join(root, f);
    const to = join(path, f);
    if (!existsSync(from) || !lstatSync(from).isFile() || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
  }
}

/** Names the entries that a plain copy cannot carry: a submodule (tracked) or a nested repository (untracked). */
function unsupported(root, files) {
  const gitlinks = new Set(
    pathsZ(git(["ls-files", "-s", "-z"], root))
      .filter((e) => e.startsWith("160000"))
      .map((e) => e.slice(e.indexOf("\t") + 1)),
  );
  const skipped = [];
  for (const f of files) {
    if (gitlinks.has(f)) skipped.push({ path: f, reason: "submodule: its content is not reviewed" });
    else if (f.endsWith("/")) skipped.push({ path: f.slice(0, -1), reason: "nested repository: its content is not reviewed" });
  }
  return skipped;
}

/** Links the ignored folders (for example node_modules) from the repository into the tree. */
function linkFolders(root, path, link) {
  for (const p of link) if (existsSync(join(root, p)) && !existsSync(join(path, p))) symlinkSync(join(root, p), join(path, p));
}

/**
 * Copies the uncommitted work of the repository into the tree and commits it there, so that HEAD of the tree holds
 * the change. The commit is made with plumbing (write-tree, commit-tree): no commit hook runs on this throwaway
 * snapshot, and no hook is skipped by a flag. A symbolic link is copied as a link with its own target (a relative
 * target stays relative, so the copy never points into the tree of the user). A submodule and a nested repository
 * are not copied: each one is listed in `skipped` and printed as a line. Returns whether there was work to copy, and
 * the skipped entries.
 */
function snapshotWork(root, path) {
  const work = uncommitted(root);
  const skipped = unsupported(root, [...work.copy, ...work.remove]);
  const left = new Set(skipped.flatMap((s) => [s.path, `${s.path}/`]));
  const copy = work.copy.filter((f) => !left.has(f));
  const removed = work.remove.filter((f) => !left.has(f));
  for (const s of skipped) console.error(`review-tree: not reviewed: ${s.path} (${s.reason})`);
  if (copy.length + removed.length === 0) return { snapshot: false, skipped };
  for (const f of removed) rmSync(join(path, f), { force: true });
  for (const f of copy) {
    mkdirSync(dirname(join(path, f)), { recursive: true });
    rmSync(join(path, f), { recursive: true, force: true });
    cpSync(join(root, f), join(path, f), { recursive: true, verbatimSymlinks: true });
  }
  git(["add", "-A"], path);
  const tree = git(["write-tree"], path).trim();
  const commit = git([...IDENTITY, "commit-tree", tree, "-p", "HEAD", "-m", "review snapshot of the uncommitted work"], path).trim();
  git(["checkout", "--detach", "--quiet", commit], path);
  return { snapshot: true, skipped };
}

/** The reason why a path is not a tree that `create` made, or null when it is one. */
function refusal(path) {
  if (!isAbsolute(path)) return "the path is not absolute";
  if (basename(path) !== "tree") return 'the folder is not named "tree"';
  const parent = dirname(path);
  if (!PARENT_NAME.test(basename(parent))) return "the parent folder name is not a review folder name";
  if (realpathSync(dirname(parent)) !== realpathSync(tmpdir())) return "the parent folder is not in the temporary folder";
  const marker = join(parent, MARKER);
  if (!existsSync(marker) || !lstatSync(marker).isFile() || readFileSync(marker, "utf8") !== MARKER_TEXT) {
    return "the parent folder has no marker file of create";
  }
  return null;
}

/**
 * Removes a review tree that `create` made, with its folder. Anything else stays.
 *
 * @param {string} root The repository (kept for the command line; not used).
 * @param {string} path The absolute path of the tree that `create` printed.
 * @returns {boolean} True when a tree was removed, false when its folder is already gone.
 * @throws {Error} The path is not a tree that `create` made. Nothing is deleted.
 */
export function remove(root, path) {
  if (isAbsolute(path) && !existsSync(dirname(path))) return false;
  const reason = refusal(path);
  if (reason) throw new RefusedError(`not a review tree: ${path} (${reason}). Nothing is deleted.`);
  const existed = existsSync(path);
  rmSync(dirname(path), { recursive: true, force: true });
  return existed;
}

class RefusedError extends Error {}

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
      console.log(remove(root, rest[0]) ? "review-tree: removed." : "review-tree: no such tree.");
      return 0;
    }
  } catch (e) {
    console.error(`review-tree: ${e.message}`);
    return e instanceof RefusedError ? 2 : 1;
  }
  console.error("usage: review-tree.mjs create [--root <dir>] [--head <ref>] [--link a,b]\n       review-tree.mjs remove <tree path> [--root <dir>]");
  return 2;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
