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
  "^skills/code-health/scripts/shell\\.mjs$",
  "^skills/solution-spec/scripts/spec-check\\.mjs$",
  "^skills/commit-blocks/scripts/split-check\\.mjs$",
].join("|");
const MOD = "mods/shark-overdrive/src";
const PLAYER = "mods/shark-overdrive/player";
const FEATURE_REASON =
  "A function that takes `$` cannot be passed in from the entry, because the engine follows `$` across files " +
  "only into function declarations.";
const TESTS = require("./test-files.cjs");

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
      to: { pathNot: "^mods/$1/|claude-code", dependencyTypesNot: ["core"] },
    },
    {
      name: "mod-src-no-node",
      comment: "Mod source runs in the engine, which has no process, fs or network: it imports no node:* module.",
      severity: "error",
      from: { path: `^${MOD}/` },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "mod-player-builtins-only",
      comment: "The player runs as a plain node script: it imports node:* modules and its own files, never an npm package.",
      severity: "error",
      from: { path: `^${PLAYER}/` },
      to: { dependencyTypesNot: ["local", "core"] },
    },
    {
      name: "mod-player-apart",
      comment: "The player and the mod source share no file: they talk through the CLI and the status JSON.",
      severity: "error",
      from: { path: `^${PLAYER}/` },
      to: { path: "^mods/shark-overdrive/(src|tests)/" },
    },
    {
      name: "mod-src-no-player",
      comment: "The other side of mod-player-apart: the mod source and its tests import no player file.",
      severity: "error",
      from: { path: "^mods/shark-overdrive/(src|tests)/" },
      to: { path: `^${PLAYER}/` },
    },
    {
      name: "mod-entry-wires",
      comment: "Only the entry and a feature import a feature.",
      severity: "error",
      from: { path: `^${MOD}/`, pathNot: `^${MOD}/(register\\.ts|features/)` },
      to: { path: `^${MOD}/features/` },
    },
    {
      name: "mod-features-apart",
      comment: "A feature imports another feature only through session-facts (status and agents: see the next rules).",
      severity: "error",
      from: { path: `^${MOD}/features/([^/]+)/`, pathNot: `^${MOD}/features/(status|agents)/` },
      to: { path: `^${MOD}/features/`, pathNot: `^${MOD}/features/($1/|session-facts\\.ts)` },
    },
    {
      name: "mod-features-apart-status",
      comment: `The status feature also imports board/open.ts, and nothing else of another feature. ${FEATURE_REASON}`,
      severity: "error",
      from: { path: `^${MOD}/features/status/` },
      to: {
        path: `^${MOD}/features/`,
        pathNot: `^${MOD}/features/(status/|session-facts\\.ts$|board/open\\.ts$)`,
      },
    },
    {
      name: "mod-features-apart-agents",
      comment: `The agents feature also imports board/lanes.ts, and nothing else of another feature. ${FEATURE_REASON}`,
      severity: "error",
      from: { path: `^${MOD}/features/agents/` },
      to: {
        path: `^${MOD}/features/`,
        pathNot: `^${MOD}/features/(agents/|session-facts\\.ts$|board/lanes\\.ts$)`,
      },
    },
    {
      name: "mod-kit-no-draw",
      comment: "A kit reader returns values; it does not draw.",
      severity: "error",
      from: { path: `^${MOD}/kit/` },
      to: { path: `^${MOD}/(views|ui|features)/` },
    },
    {
      name: "mod-views-no-engine",
      comment: "A view draws typed data; it runs nothing.",
      severity: "error",
      from: { path: `^${MOD}/(views|ui)/` },
      to: { path: `^${MOD}/(kit/|features/|register\\.ts)` },
    },
    {
      name: "mod-ui-below-views",
      comment: "A ui file is a base for the views: it never imports a view.",
      severity: "error",
      from: { path: `^${MOD}/ui/` },
      to: { path: `^${MOD}/views/` },
    },
    {
      name: "mod-model-pure",
      comment: "Model files import only model files and the state types.",
      severity: "error",
      from: { path: `^${MOD}/model/` },
      to: { pathNot: "^mods/shark-overdrive/(src/model/|types/)" },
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
