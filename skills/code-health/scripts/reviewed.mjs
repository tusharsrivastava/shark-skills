/**
 * The record of the reviews (`.git/shark-health/reviewed.json`), and what is stale against it. Stale is computed, never
 * marked: each reviewed file keeps a signature of its content and of the review's inputs (rows, budgets, rules,
 * accepted findings), and a file is stale when its signature now is another one. So no writer can forget to mark it,
 * and no lock is needed: a write that is lost only makes a file stale again.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The signature of one file for a review with these inputs; "gone" when it cannot be read. */
export function signature(root, file, inputs) {
  try {
    return createHash("sha256").update(inputs).update("\0").update(readFileSync(join(root, file))).digest("hex").slice(0, 24);
  } catch {
    return "gone";
  }
}

export function signatures(root, files, inputs) {
  return Object.fromEntries(files.map((f) => [f, signature(root, f, inputs)]));
}

/** The recorded reviews by file: { sig, base, findings }. */
export function readReviewed(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {}; // none yet, or a broken file: everything is stale
  }
}

/**
 * Splits files into stale files and the open findings of the reviewed ones. `covers(base)` says whether a review
 * against that commit stands for the base asked now (the same commit or an older one).
 */
export function reviewState(reviewed, sigs, covers) {
  const stale = [];
  const findings = [];
  for (const [file, sig] of Object.entries(sigs)) {
    const last = reviewed[file];
    if (last?.sig === sig && covers(last.base)) findings.push(...last.findings);
    else stale.push(file);
  }
  return { stale, findings };
}

/**
 * Records a finished review: the files whose content did not change while it ran. A record of the same content against
 * an older base (`covers`) is kept: it reviewed more.
 */
export function recordReviewed(path, { before, after, base, findings, covers }) {
  const reviewed = readReviewed(path);
  for (const [file, sig] of Object.entries(before)) {
    const last = reviewed[file];
    const isStronger = last?.sig === sig && last.base !== base && covers(last.base);
    if (after[file] === sig && !isStronger) reviewed[file] = { sig, base, findings: findings.filter((f) => f.file === file) };
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(reviewed, null, 1) + "\n");
}
