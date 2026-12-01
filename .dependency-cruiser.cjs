/**
 * The architecture rules of the shark kit, checked by `arch:check` (dependency-cruiser, pinned in AGENTS.local.md).
 *
 * - Node built-ins only: a kit script imports `node:*` modules and kit files, never an npm package. The kit stays
 *   dependency-free, so it runs the same in Claude Code, Codex and Cursor.
 * - Hooks are the outer layer: hooks may import skill scripts; a skill script never imports a hook.
 * - Named shared files only: one skill imports another skill only through a file listed in SHARED. Every other
 *   script is private to its skill.
 * - code-health is the base: it imports no other skill.
 * - Production code never imports a test, test data or an evals file.
 */
const SHARED = [
  "^skills/code-health/scripts/health\\.mjs$",
  "^skills/code-health/scripts/toolenv\\.mjs$",
  "^skills/code-health/scripts/project\\.mjs$",
  "^skills/code-health/scripts/junit\\.mjs$",
  "^skills/code-health/scripts/main\\.mjs$",
  "^skills/solution-spec/scripts/spec-check\\.mjs$",
  "^skills/commit-blocks/scripts/split-check\\.mjs$",
].join("|");
const TESTS = "(\\.test\\.mjs$|/testdata/|^evals/|/rules/cases/)";

module.exports = {
  forbidden: [
    {
      name: "node-builtins-only",
      comment: "A kit script imports only node:* modules and kit files, never an npm package.",
      severity: "error",
      from: { pathNot: `${TESTS}|^mods/` },
      to: { dependencyTypesNot: ["local", "core"] },
    },
    {
      name: "hooks-are-outer",
      comment: "A skill script never imports a hook: hooks are the outer layer.",
      severity: "error",
      from: { path: "^skills/" },
      to: { path: "^hooks/" },
    },
    {
      name: "shared-files-only",
      comment: "One skill imports another skill only through a shared file (see SHARED in .dependency-cruiser.cjs).",
      severity: "error",
      from: { path: "^skills/([^/]+)/" },
      to: { path: "^skills/", pathNot: [`^skills/$1/`, SHARED] },
    },
    {
      name: "code-health-is-base",
      comment: "code-health imports no other skill: the other skills build on it.",
      severity: "error",
      from: { path: "^skills/code-health/" },
      to: { path: "^skills/", pathNot: "^skills/code-health/" },
    },
    {
      name: "no-test-imports",
      comment: "Production code never imports a test, test data or an evals file.",
      severity: "error",
      from: { pathNot: TESTS },
      to: { path: TESTS },
    },
    {
      name: "mods-only-draw",
      comment: "A mod imports only its own files and the engine's types: the kit owns the logic, and a mod runs its scripts.",
      severity: "error",
      from: { path: "^mods/([^/]+)/", pathNot: "/tests/" },
      to: { pathNot: "^mods/$1/|claude-code" },
    },
    {
      name: "no-circular",
      comment: "No import cycle between kit files.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    // No includeOnly: it would drop an npm import before node-builtins-only sees it.
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^\\.config/" },
    moduleSystems: ["es6", "cjs"],
  },
};
