/**
 * The ship status of a repository, for shark:code-health (T-20261202-5970, D-20261203-8d93): shipped, shippable, or not
 * ready, with the factors of a closed table. Pure rules; `shipAnswer` in health.mjs gives them the facts.
 */

/** A quality score under this is low code quality: C+ and below (D-20261203-e8ba). */
export const QUALITY_BAR = 80;

/**
 * The closed table, in order: id, whether it holds for the facts, its short text, and its detail (a count or a
 * grade). An item that no one judged counts as a missing feature until someone judges it.
 */
const FACTORS = [
  { id: "quality", holds: (f) => f.quality !== null && f.quality.score < QUALITY_BAR, text: "low code quality", detail: (f) => ({ grade: f.quality.grade }) },
  { id: "defects", holds: (f) => f.defects > 0, text: "known defects", detail: (f) => ({ count: f.defects }) },
  { id: "missing", holds: (f) => f.missing + f.unjudged > 0, text: "missing features", detail: (f) => ({ count: f.missing + f.unjudged, unjudged: f.unjudged }) },
  { id: "bench", holds: (f) => !f.benchPassed, text: "not bench tested", detail: () => ({}) },
  { id: "tag", holds: (f) => !f.mainTagged, text: "main not tagged", detail: () => ({}) },
];

const BREAKING = /^[a-z]+(\([^)]*\))?!:|^BREAKING[ -]CHANGE:/m;

/**
 * The version bump of the commit messages after a tag.
 *
 * @param {string[]} messages The full commit messages.
 * @returns {"major" | "minor" | "patch" | null} Null without a commit. Any commit is at least a patch.
 *
 * @example
 * bumpOf(["fix: a", "feat(pane): b"]); // "minor"
 */
export function bumpOf(messages) {
  if (!messages.length) return null;
  if (messages.some((m) => BREAKING.test(m))) return "major";
  return messages.some((m) => /^feat(\([^)]*\))?:/.test(m)) ? "minor" : "patch";
}

/**
 * The next version after a tag.
 *
 * @param {string | null} tag The tag on main, for example `v0.3.3`; null without one (as 0.0.0).
 * @param {string[]} messages The commit messages after the tag.
 * @returns {string | null} Null without a commit. On 0.x a breaking change is a minor bump.
 *
 * @example
 * nextVersion("v0.3.3", ["feat: a"]); // "0.4.0"
 */
export function nextVersion(tag, messages) {
  const bump = bumpOf(messages);
  if (bump === null) return null;
  const [major, minor, patch] = (tag ?? "0.0.0").replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  if (bump === "major" && major > 0) return `${major + 1}.0.0`;
  if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
  return `${major}.${minor + 1}.0`;
}

/**
 * The ship state from the facts.
 *
 * @param {object} input `shipped` (the main tag version or "none"), `next`, `ahead` (commits after the tag), and
 *   `facts`: `quality` ({ score, grade } or null), `defects`, `missing`, `unjudged`, `benchPassed`, `mainTagged`,
 *   and `check` ({ exit }) when a `ship:check` row replaces the table.
 * @returns {{ state: "shipped" | "shippable" | "not-ready", shipped: string, next: string | null, factors: { id: string, text: string, count?: number, unjudged?: number, grade?: string }[], firstFactor: object | null }}
 *
 * @example
 * shipState({ shipped: "0.3.3", next: "0.4.0", ahead: 2, facts }).state; // "shippable" when no factor holds
 */
export function shipState({ shipped, next, ahead, facts }) {
  if (ahead === 0) return { state: "shipped", shipped, next: null, factors: [], firstFactor: null };
  const factors = facts.check
    ? facts.check.exit === 0 ? [] : [{ id: "check", text: "ship:check fails" }]
    : FACTORS.filter((f) => f.holds(facts)).map((f) => ({ id: f.id, text: f.text, ...f.detail(facts) }));
  return { state: factors.length ? "not-ready" : "shippable", shipped, next, factors, firstFactor: factors[0] ?? null };
}
