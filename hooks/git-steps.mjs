/** The git and `gh pr create` steps of a command, for the hooks that check them before they run. */
import { statSync } from "node:fs";
import { folderAfter, stepsOf } from "../skills/code-health/scripts/shell.mjs";

const REPOSITORY_OPTION = /^--(git-dir|work-tree)(=|$)/;
const REPOSITORY_VARIABLE = /^GIT_(DIR|WORK_TREE)(=|$)/;
const HAS_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree"]);

/** Whether a path is a folder on this disk. */
export function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Reads the steps of a command with the folders of this disk: a folder that a `cd` cannot reach is not known.
 *
 * @param {string} command The command as typed.
 * @param {string} cwd The absolute folder of the session.
 * @returns {ReturnType<typeof stepsOf>} The steps, as `stepsOf` gives them.
 * @example
 * shellStepsOf("cd /no/such/folder; git commit", "/A")[1].dir // null
 */
export const shellStepsOf = (command, cwd) => stepsOf(command, cwd, isFolder);

/** A word before the subcommand that the shell fills in can be an option that names another repository. */
const namesRepository = (word) => word === null || REPOSITORY_OPTION.test(word);

function gitStep({ words, dir }) {
  let here = dir;
  let isElsewhere = false;
  let at = 1;
  for (; at < words.length && (words[at] === null || words[at].startsWith("-")); at += HAS_VALUE.has(words[at]) ? 2 : 1) {
    if (words[at] === "-C") here = folderAfter(here, words[at + 1] ?? null);
    isElsewhere ||= namesRepository(words[at]);
  }
  return { kind: words[at], args: words.slice(at + 1), dir: isElsewhere ? null : here };
}

/** A `git add` that another program starts (`xargs git add`): its paths are not known. */
function otherAdd({ words, dir }) {
  const at = words.indexOf("git");
  const step = at > 0 ? gitStep({ words: words.slice(at), dir }) : null;
  return step?.kind === "add" ? { ...step, args: [null] } : null;
}

function readStep({ words, dir }) {
  if (words[0] === "git") return gitStep({ words, dir });
  if (words.slice(0, 3).join(" ") === "gh pr create") return { kind: "pr", args: words.slice(3), dir };
  return otherAdd({ words, dir });
}

const setsRepository = ({ words, env }) => [...Object.keys(env), ...words].some((word) => word !== null && REPOSITORY_VARIABLE.test(word));

/**
 * Reads the steps that run git, and the steps that run `gh pr create`.
 *
 * @param {ReturnType<typeof import("../skills/code-health/scripts/shell.mjs").stepsOf>} steps The steps of one command.
 * @returns {{ kind: string|undefined, args: (string|null)[], dir: string|null }[]} `kind`: the git subcommand, or "pr".
 *   `args`: the words after it. `dir`: the folder where it runs, null when it is not known.
 * @example
 * gitStepsOf(stepsOf("git -C /B commit -m x", "/A")) // [{ kind: "commit", args: ["-m", "x"], dir: "/B" }]
 * gitStepsOf(stepsOf("git --git-dir=/B/.git push", "/A")) // [{ kind: "push", args: [], dir: null }]
 */
export function gitStepsOf(steps) {
  const isElsewhere = steps.some(setsRepository);
  return steps.map(readStep).filter(Boolean).map((step) => (isElsewhere ? { ...step, dir: null } : step));
}

/**
 * Gives the base branch that a `gh pr create` step names.
 *
 * @param {ReturnType<typeof gitStepsOf>} steps The steps to read.
 * @returns {string|null|undefined} The name, undefined without `--base`, null when the text does not give it.
 */
export function namedBase(steps) {
  const args = steps.filter((step) => step.kind === "pr").flatMap((step) => step.args);
  const at = args.findIndex((word) => word === "--base" || word?.startsWith("--base="));
  if (at === -1) return undefined;
  return args[at] === "--base" ? (args[at + 1] ?? null) : args[at].slice("--base=".length);
}
