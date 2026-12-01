/**
 * Shell text: what is a command and what is only text. The test records and the commit gate use withoutHeredocs; the
 * secrets guard uses withoutInertWildcards.
 */

/**
 * The command without the bodies of its heredocs, where a word is text and the shell expands no glob. A here-string
 * (`<<<word`) is not a heredoc: the lines after it are commands.
 */
export function withoutHeredocs(command) {
  const lines = command.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    for (const m of lines[i].matchAll(/(?<!<)<<(?!<)(-?)\s*(['"]?)([\w.-]+)\2/g)) {
      const end = (l) => (m[1] ? l.replace(/^\t+/, "") : l) === m[3];
      while (i + 1 < lines.length && !end(lines[i + 1])) i++;
      i++;
    }
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- inert wildcards (the secrets guard)
//
// The parser below knows a small part of the shell language on purpose. A command that it does not know whole (`$`, a
// backtick, a backslash outside quotes, a parenthesis, a comment, `&`, an unknown command) has no inert text at all.

/** A longer command has no inert text: the guard must answer before its hook times out, and a time-out refuses nothing. */
const MAX_PARSED = 20_000;

const TOKEN = new RegExp(
  [
    String.raw`(?<space>[ \t]+)`,
    String.raw`(?<sep>\n|;|&&|\|\|?)`,
    String.raw`(?<heredoc><<[ \t]*(?:'(?<sq>\w+)'|"(?<dq>\w+)"|(?<open>\w+))(?=[\s;|&>]|$))`,
    String.raw`(?<dup>(?:(?<=^|[\s;|&])[12])?>&[12](?!\w))`,
    String.raw`(?<redirect>(?:(?<=^|[\s;|&])[012]|&)?>>?(?![<>(&|])|<(?![<>(&]))`,
    String.raw`(?<quoted>'[^'\n]*'|"(?:[^"\\$` + "`" + String.raw`!\n]|\\[^"\\$` + "`" + String.raw`!\n]|\$(?="))*")`,
    String.raw`(?<bare>[\w./:@%+,=~^*?[\]{}!-]+)`,
  ].join("|"),
  "y",
);

/** The bounds of a heredoc body that starts at `start`: { end, next }, or null without its end line. */
function heredocBounds(command, start, tag) {
  for (let at = start; at < command.length; ) {
    const eol = command.indexOf("\n", at);
    const stop = eol === -1 ? command.length : eol;
    if (command.slice(at, stop) === tag) return { end: at, next: stop };
    at = stop + 1;
  }
  return null;
}

/** Gives a heredoc token its body; returns where the command goes on, or null when the shell could expand the body. */
function readBody(command, start, token) {
  const { sq, dq, open } = token.groups;
  const bounds = heredocBounds(command, start, sq ?? dq ?? open);
  if (!bounds) return null;
  if (open && /[$`\\]/.test(command.slice(start, bounds.end))) return null;
  token.body = { start, end: bounds.end, literal: !open };
  return bounds.next;
}

/** The tokens of a command, or null when one part of it is not known. */
function tokensOf(command) {
  const tokens = [];
  let heredoc = null;
  for (let at = 0; at < command.length; ) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(command);
    if (!m || (m.groups.heredoc && heredoc)) return null;
    const token = { groups: m.groups, text: m[0], start: at };
    tokens.push(token);
    at += m[0].length;
    if (m.groups.heredoc) heredoc = token;
    if (m[0] === "\n" && heredoc) {
      at = readBody(command, at, heredoc);
      if (at === null) return null;
      heredoc = null;
    }
  }
  return heredoc ? null : tokens;
}

const newStatement = () => ({ words: [], targets: [], body: null, isPiped: false });

function wordOf({ groups, text, start }) {
  const isQuoted = groups.quoted !== undefined;
  return isQuoted ? { text: text.slice(1, -1), start: start + 1, isQuoted, isWhole: true } : { text, start, isQuoted, isWhole: true };
}

const isWord = ({ groups }) => (groups.quoted ?? groups.bare) !== undefined;

/** Adds a word token to the open word, or to the words or targets of a statement. */
function addWord(statement, open, token) {
  if (open.word) open.word.isWhole = false;
  else {
    open.word = wordOf(token);
    (open.wantsTarget ? statement.targets : statement.words).push(open.word);
  }
  open.wantsTarget = false;
}

/**
 * The simple commands of a shell command, or null: { words, targets (of redirects), body (of its heredoc), isPiped }.
 * A word that joins quoted and bare parts is not `isWhole`.
 */
function statementsOf(command) {
  const tokens = tokensOf(command);
  if (!tokens) return null;
  const out = [newStatement()];
  const open = { word: null, wantsTarget: false };
  for (const token of tokens) {
    const { sep, redirect, space } = token.groups;
    if (isWord(token)) {
      addWord(out.at(-1), open, token);
      continue;
    }
    open.word = null;
    if (open.wantsTarget && !space) return null;
    if (redirect) open.wantsTarget = true;
    if (token.body) out.at(-1).body = token.body;
    if (sep) out.push({ ...newStatement(), isPiped: sep === "|" });
  }
  return open.wantsTarget ? null : out;
}

/** Programs that do not run the text of another command. No shell builtin that does (eval, trap, read, alias) is one. */
const READERS = new Set("cat cd cut diff echo egrep fgrep find git grep head jq ls mkdir printf pwd rg sed sort tail tr true uniq wc".split(" "));
/** Of these, the ones that may stand next to a heredoc that is written to a file. */
const VIEWERS = new Set("cat cd echo head ls mkdir pwd tail true wc".split(" "));
const DATA_FILE = /^\/dev\/null$|\.(md|txt|csv|log)$/;

const isBareWord = (word) => Boolean(word) && word.isWhole && !word.isQuoted;
const programOf = ({ words }) => (isBareWord(words[0]) ? words[0].text : null);
const isEmpty = ({ words, targets, body }) => !words.length && !targets.length && !body;

/** A Python that takes its whole program from a heredoc that the shell does not expand. */
function isPythonHeredoc(statement) {
  const args = statement.words.slice(1);
  const isFromStdin = !args.length || (args.length === 1 && isBareWord(args[0]) && args[0].text === "-");
  return /^python3?(\.\d+)?$/.test(programOf(statement) ?? "") && isFromStdin && Boolean(statement.body?.literal);
}

const SED_ADDRESS = String.raw`(?:\d+|\$|/(?:\\.|[^/\\\n])*/)`;
const SED_COMMAND = new RegExp(
  String.raw`\s*(?:(?<address>${SED_ADDRESS}(?:,${SED_ADDRESS})?)\s*)?!?(?:s([/|,#@:])(?<regex>(?:\\.|(?!\2)[^\\\n])*)\2(?:\\.|(?!\2)[^\\\n])*\2[gpI0-9]*|[dpq])\s*(?:;|$)`,
  "dy",
);

/** The regex parts of a sed script that holds only `s`, `d`, `p` and `q`, as [start, end); else none. */
function sedRegexes(script) {
  const out = [];
  for (let at = 0; at < script.length; at = SED_COMMAND.lastIndex) {
    SED_COMMAND.lastIndex = at;
    const m = SED_COMMAND.exec(script);
    if (!m) return [];
    out.push(m.indices.groups.address, m.indices.groups.regex);
  }
  return out.filter(Boolean);
}

function sedRanges({ words }) {
  const args = words.slice(1);
  const isKnown = args.every((w) => !w.text.startsWith("-") || /^-[nErsue]+$|^-i[.\w]*$/.test(w.text));
  if (!isKnown) return [];
  return args.filter((w) => w.isQuoted && w.isWhole).flatMap((w) => sedRegexes(w.text).map(([a, b]) => [w.start + a, w.start + b]));
}

const GREP_OPTION = /^-(?:[EFPGinowvcHhlLqsrRxe]+|[ABCm]\d+)$/;
const RG_OPTION = /^-(?:[FPinowvcHhlLqsxe]+|[ABCm]\d+)$/;

/** The pattern of a grep: its first argument after options that take no glob. */
function grepRanges(statement) {
  const option = programOf(statement) === "rg" ? RG_OPTION : GREP_OPTION;
  const first = statement.words.slice(1).find((w) => !(isBareWord(w) && option.test(w.text)));
  const isPattern = first?.isQuoted && first.isWhole && !first.text.startsWith("-");
  return isPattern ? [[first.start, first.start + first.text.length]] : [];
}

const RE_FUNCTIONS = "sub|subn|match|search|fullmatch|findall|finditer|split|compile";
const PY_STRING = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`;
const PY_TEXT = new RegExp(
  String.raw`#[^\n]*|(?<![\w.])re\.(?:${RE_FUNCTIONS})\(\s*[rR]?(?<regex>${PY_STRING})(?=\s*[,)])|(?<prefix>[A-Za-z]{0,3})(?:"""(?:\\[\s\S]|[^\\])*?"""|'''(?:\\[\s\S]|[^\\])*?'''|${PY_STRING}|(?<open>["'][\s\S]*))`,
  "dg",
);
/** Words with which a Python program can run a shell, list files, or make a regex into other text. */
const PY_RUNS = /subprocess|system|popen|spawn|exec|eval|glob|fnmatch|listdir|scandir|iterdir|walk|attr|vars|locals|modules|\.pattern|__|import\s*\*/i;
const PY_IMPORT = /^[ \t]*import[ \t]+[\w.]+(?:[ \t]*,[ \t]*[\w.]+)*[ \t]*$/gm;
/** A use of the name `re` that can make it another thing than the module. */
const OTHER_RE = new RegExp(String.raw`\bre\b(?!\.(?:[A-Z]+\b(?!\s*=)|(?:escape|${RE_FUNCTIONS})\())`);

/** The literal regexes of a Python program that go straight into the `re` module, as [start, end); else none. */
function pythonRegexes(program) {
  if (PY_RUNS.test(program)) return [];
  const texts = [...program.matchAll(PY_TEXT)];
  if (texts.some((m) => m.groups.open || /[ft]/i.test(m.groups.prefix ?? ""))) return [];
  const code = program.replace(PY_TEXT, (text) => (text.startsWith("#") ? "" : "S")).replace(PY_IMPORT, "");
  if (/[^\x00-\x7f]/.test(code) || OTHER_RE.test(code)) return [];
  return texts.map((m) => m.indices.groups.regex).filter(Boolean);
}

/** Whether a command only shows text or writes it to data files, so that nothing in it can run the body of a heredoc. */
const onlyShowsText = (all) => all.every((s) => (isEmpty(s) || VIEWERS.has(programOf(s))) && !s.isPiped && s.targets.every((t) => t.isWhole && DATA_FILE.test(t.text)));

/** The parts of one simple command whose wildcards no shell expands, as [start, end). */
function inertRanges(statement, command, isText) {
  const { body } = statement;
  const program = programOf(statement);
  if (isPythonHeredoc(statement)) return pythonRegexes(command.slice(body.start, body.end)).map(([a, b]) => [body.start + a, body.start + b]);
  if (program === "sed") return sedRanges(statement);
  if (/^([ef]?grep|rg)$/.test(program)) return grepRanges(statement);
  const isCat = program === "cat" && statement.words.length === 1;
  return body && isCat && isText ? [[body.start, body.end]] : [];
}

/**
 * The command with each wildcard (`*`, `?`) that no shell expands written as `x`: the regex of a plain `sed` or `grep`,
 * the regex of a `re` call in a Python heredoc, and a heredoc that `cat` shows or writes to a data file. Any other
 * wildcard stays, also when it only looks like text: what is not known counts as expanded.
 *
 * @example
 * withoutInertWildcards("sed 's/.*=//' notes.txt") // "sed 's/.x=//' notes.txt"
 * withoutInertWildcards("bash -c 'ls *.md'") // unchanged
 */
export function withoutInertWildcards(command) {
  if (command.length > MAX_PARSED) return command;
  const all = statementsOf(command);
  if (!all?.every((s) => isEmpty(s) || READERS.has(programOf(s)) || isPythonHeredoc(s))) return command;
  const chars = command.split("");
  const isText = onlyShowsText(all);
  for (const [start, end] of all.flatMap((s) => inertRanges(s, command, isText))) {
    for (let i = start; i < end; i++) if (chars[i] === "*" || chars[i] === "?") chars[i] = "x";
  }
  return chars.join("");
}
