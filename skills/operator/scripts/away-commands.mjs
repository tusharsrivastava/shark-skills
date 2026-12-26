/** The commands that a shell text runs and the files that it writes, for the hard-deny rules of away mode. */
import { basename, resolve } from "node:path";
import { stepsOf, withoutHeredocs } from "../../code-health/scripts/shell.mjs";

const MAX_DEPTH = 10;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const SCRIPT_OPTION = /^-\w*c\w*$/;
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** The programs that start another program, each with its options that take a value. */
const LAUNCHERS = new Map([
  ["builtin", []],
  ["command", []],
  ["env", ["-u", "-C", "--unset", "--chdir"]],
  ["exec", ["-a"]],
  ["nice", ["-n"]],
  ["nohup", []],
  ["sudo", ["-u", "-g", "-h", "-p", "-C"]],
  ["timeout", ["-s", "-k"]],
  ["xargs", ["-I", "-L", "-n", "-P", "-s", "-E", "-d", "-a"]],
]);

const nameOf = (word) => basename(word ?? "");

/** The index of the first word that is no option, no option value and no assignment. */
function commandStart(words, withValue) {
  let at = 1;
  while (at < words.length && /^-/.test(words[at] ?? "")) at += withValue.includes(words[at]) ? 2 : 1;
  while (ASSIGNMENT.test(words[at] ?? "")) at++;
  return at;
}

/** The words of the program that runs in the end, without the programs that only start it. */
function launched(words) {
  let rest = words;
  for (let name = nameOf(rest[0]); LAUNCHERS.has(name); name = nameOf(rest[0])) {
    const start = commandStart(rest, LAUNCHERS.get(name));
    rest = rest.slice(name === "timeout" ? start + 1 : start);
  }
  return rest;
}

/** The shell text that a command runs (`sh -c`, `eval`); null when it runs none or the text is not known. */
function scriptOf([program, ...args]) {
  if (program === "eval") return args.includes(null) ? null : args.join(" ");
  const at = SHELLS.has(nameOf(program)) ? args.findIndex((word) => SCRIPT_OPTION.test(word ?? "")) : -1;
  return at === -1 ? null : (args[at + 1] ?? null);
}

/**
 * Gives each command that a shell text runs, also through `sh -c`, `eval`, `env` or an `if` block.
 *
 * @param {string} text The shell text.
 * @param {string} cwd The absolute folder where the text starts.
 * @returns {{ words: (string|null)[], raw: string, dir: string|null }[]} `words`: the program and its arguments, null for
 *   a word that the shell fills in. `raw`: the step as typed. `dir`: the folder, null when it is not known.
 * @example
 * commandsOf("env sh -c 'git push'", "/A").at(-1).words // ["git", "push"]
 */
export function commandsOf(text, cwd, depth = 0) {
  if (depth > MAX_DEPTH) return [];
  return stepsOf(text, cwd).flatMap(({ words, raw, dir }) => {
    const command = launched(words);
    const script = scriptOf(command);
    return [{ words: command, raw, dir }, ...(script === null ? [] : commandsOf(script, dir ?? cwd, depth + 1))];
  });
}

/**
 * Gives a command as one line: the program without its folder, and each argument as one word.
 *
 * @param {(string|null)[]} words The words of `commandsOf`.
 * @returns {string} The line. A word that is not known is `$`.
 * @example
 * lineOf(["/usr/bin/git", "push", null]) // "git push $"
 */
export const lineOf = ([program, ...args]) => [nameOf(program), ...args.map((word) => word?.replace(/\s+/g, "_") ?? "$")].join(" ");

const OUTPUT = /(?:&>>?|>>|>\||<>|>)[ \t]*(["']?)([^\s"';&|<>()]+)\1/g;
const isInPlace = (args) => args.some((word) => /^(?:-\w*i|--in-place)/.test(word));
const all = (args) => args;

/** A copy writes its last argument, or the file with the same name in it when that is a folder. */
const copied = (args) => {
  const target = args.at(-1) ?? "";
  return [target, ...args.slice(0, -1).map((source) => `${target}/${basename(source)}`)];
};

/** The arguments that each program writes. */
const WRITERS = new Map([
  ["cp", copied],
  ["install", copied],
  ["ln", copied],
  ["mv", (args) => [...args, ...copied(args)]],
  ["perl", (args) => (isInPlace(args) ? args : [])],
  ["rm", all],
  ["sed", (args) => (isInPlace(args) ? args : [])],
  ["tee", all],
  ["truncate", all],
  ["unlink", all],
]);

/** The arguments of a step as typed, without quotes: a path keeps its name also when a variable starts it. */
function typedArguments({ words, raw }) {
  const typed = raw.split(/\s+/).map((word) => word.replace(/["']/g, ""));
  const start = typed.findIndex((word) => nameOf(word) === nameOf(words[0]));
  return start === -1 ? [] : typed.slice(start + 1);
}

/**
 * Gives the files that a shell text writes: the targets of `>`, and the arguments of `tee`, `cp`, `mv`, `rm`, `sed -i`.
 *
 * @param {string} text The shell text.
 * @param {string} cwd The absolute folder where the text starts.
 * @returns {string[]} The absolute paths. The text of a variable stays in the path.
 * @example
 * writesOf("cd sub && echo x > a.json", "/A").includes("/A/sub/a.json") // true
 */
export function writesOf(text, cwd) {
  const commands = commandsOf(text, cwd);
  const dirs = [...new Set([cwd, ...commands.map(({ dir }) => dir ?? cwd)])];
  const targets = [...withoutHeredocs(text).matchAll(OUTPUT)].flatMap(([, , path]) => dirs.map((dir) => resolve(dir, path)));
  const written = commands.flatMap((command) => {
    const paths = WRITERS.get(nameOf(command.words[0]))?.(typedArguments(command)) ?? [];
    return paths.map((path) => resolve(command.dir ?? cwd, path));
  });
  return [...targets, ...written];
}
