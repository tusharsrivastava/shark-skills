/**
 * The programs that a command of a row starts, for shark:code-health. Every reader of a row asks here, so a runner
 * (`uv run`, `python3 -m`, `bash -c`) does not hide an analyzer from one of them.
 */

const TOKEN = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|(&&|\|\||\d*[<>]&\d*|&>)|(\$\([^()]*\))|([;&|\n()])|(\s+)|([^\s"'\\;&|<>()$]+|[<>$]+)/g;
const OPERATOR = /^(&&|\|\||[;&|\n()])$/;

/** The simple commands of a shell text, each as its words without quotes. A `$(...)` is a part of its word. */
export function simpleCommands(text) {
  const commands = [[]];
  let word = null;
  const endWord = () => {
    if (word !== null) commands.at(-1).push(word);
    word = null;
  };
  for (const [token, double, single, escaped, , , , space] of String(text).matchAll(TOKEN)) {
    if (OPERATOR.test(token)) {
      endWord();
      commands.push([]);
    } else if (space) endWord();
    else word = (word ?? "") + (double ?? single ?? escaped ?? token);
  }
  endWord();
  return commands.filter((words) => words.length > 0);
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const PYTHON = /^(python[\d.]*|pypy[\d.]*|py)$/;

/** The runners that start another program: the words that come before its own options. */
const RUNNERS = [
  ["uv", "tool", "run"], ["uv", "run"], ["uvx"], ["pipx", "run"], ["pipx"], ["poetry", "run"], ["pdm", "run"], ["pipenv", "run"],
  ["hatch", "run"], ["rye", "run"], ["conda", "run"], ["mamba", "run"], ["micromamba", "run"], ["mise", "exec"],
  ["npx"], ["bunx"], ["bun", "x"], ["npm", "exec"], ["pnpm", "dlx"], ["pnpm", "exec"], ["yarn", "dlx"], ["yarn", "exec"],
  ["env"], ["command"], ["exec"], ["nohup"], ["time"], ["nice"], ["sudo"], ["timeout"], ["xargs"],
];

/** The options of the runners that take the next word as their value. */
const VALUE_OPTIONS = new Set(
  "-p --package --python --with --with-requirements --with-editable --from --spec --project --directory --cwd --env-file --env -e --group --extra --index --index-url -n --name -u --unset -s --signal -k --kill-after -C -P -W -X -I -L".split(" "),
);

/** Programs of the shell and its text tools: they analyze no code. */
const UTILITIES = new Set("cd pushd popd echo printf true false : test [ exit set export unset source . cat tee sort uniq sed awk grep tail head tr cut jq mkdir rm touch mv cp find git".split(" "));

const baseName = (word) => (word ?? "").split("/").pop().replace(/\.exe$/i, "").replace(/(.)[@=<>~![].*$/, "$1");

function afterOptions(words) {
  let i = 0;
  while (i < words.length && words[i].startsWith("-")) {
    if (words[i] === "--") return words.slice(i + 1);
    i += VALUE_OPTIONS.has(words[i]) ? 2 : 1;
  }
  return words.slice(i);
}

const afterAssignments = (words) => words.slice(words.findIndex((w) => !/^\w+=/.test(w) && !/^[!{]$/.test(w)));

/** The words after the runner that starts them, or null when they start no runner. */
function afterRunner(words) {
  for (const runner of RUNNERS) {
    let rest = words;
    const matches = runner.every((part, i) => {
      if (i > 0) rest = afterOptions(rest);
      if ((i === 0 ? baseName(rest[0]) : rest[0]) !== part) return false;
      rest = rest.slice(1);
      return true;
    });
    if (!matches) continue;
    const after = afterOptions(rest);
    return runner[0] === "timeout" ? after.slice(1) : after;
  }
  return null;
}

/** The words after `python -m`, or null. */
function afterModule(words) {
  if (!PYTHON.test(baseName(words[0]))) return null;
  const at = words.indexOf("-m");
  return at > 0 && afterOptions(words.slice(1, at)).length === 0 ? words.slice(at + 1) : null;
}

/** The text that a shell runs with `-c`, or null. */
function shellText(words) {
  if (!SHELLS.has(baseName(words[0]))) return null;
  const at = words.findIndex((w, i) => i > 0 && /^-[a-z]*c$/.test(w));
  return at === -1 ? null : (words[at + 1] ?? "");
}

/** The programs of one simple command, behind its runners. */
function unwrap(words) {
  const own = words.every((w) => /^\w+=/.test(w)) ? [] : afterAssignments(words);
  if (!own.length) return [];
  const script = shellText(own);
  if (script !== null) return programsIn(script);
  const inner = afterRunner(own) ?? afterModule(own);
  return inner ? unwrap(inner) : [{ name: baseName(own[0]), words: own }];
}

const programsIn = (text) => simpleCommands(text).flatMap(unwrap);

/** Every program that a command starts, the shell's utilities too. */
export const allPrograms = programsIn;

/**
 * The programs that a command starts, without the shell's utilities.
 *
 * @param {string} cmd The command of a row.
 * @returns {{ name: string, words: string[] }[]} Each program with its words. The first program when there are only utilities.
 *
 * @example
 * programsOf("uv run lizard --csv .")[0].name // "lizard"
 * programsOf("bash -c 'cd src; python3 -m bandit -r .'")[0].name // "bandit"
 */
export function programsOf(cmd) {
  const all = programsIn(cmd);
  const analyzers = all.filter(({ name }) => !UTILITIES.has(name));
  return analyzers.length ? analyzers : all.slice(0, 1);
}
