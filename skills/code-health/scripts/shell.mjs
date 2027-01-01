/**
 * Shell text, read one time for the commit gate and the test records: the steps of a command, and the folder of each.
 * A value or a folder that the text does not give is null. The secrets guard does not use this file: it reads the
 * command as typed.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

const OPERATOR = /&&|\|\||\|&|;;|[&;|\n()]/y;
const REDIRECTION = /\d*(?:<<<|<<-?|&>>?|<>|>\||>>|>&|<&|[<>])(?!\()/y;
const PROCESS = /[<>]\(/y;
const BLANK = /(?:[ \t]|\\\n)+/y;
const COMMENT = /#[^\n]*/y;
const WORD_END = /[ \t\n;&|<>()]/; // the shell's own blanks: a carriage return or a no-break space is part of a word
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
const VARIABLE = /\w+|[@*#?$!\[-]/y;
const NAME = /^[A-Za-z_]\w*$/;
const ASSIGNING_EXPANSION = /^[A-Za-z_]\w*:?=/;
const MAX_DEPTH = 100;
const TILDE = /~[^\s;&|<>()/"'`$\\]*/y;

/** The index of the `)` that closes each `(`, by the index of the `(`; one pass over the text. */
function closersOf(text) {
  const closers = new Map();
  const open = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") open.push(i);
    else if (text[i] === ")" && open.length) closers.set(open.pop(), i);
  }
  return closers;
}

/**
 * Gives the index after the `))` that closes the `((` before `at`.
 *
 * @param {string} text The shell text.
 * @param {number} at The index after the `((`.
 * @param {Map<number, number>} [closers] The result of one pass over `text`; made here when it is not given.
 * @returns {number} The index after the `))`; -1 when the text is no arithmetic.
 * @example
 * arithmeticEnd("((1))", 2) // 5
 * arithmeticEnd("((a) b)", 2) // -1
 */
export function arithmeticEnd(text, at, closers = closersOf(text)) {
  const close = closers.get(at - 1);
  return close !== undefined && text[close + 1] === ")" ? close + 2 : -1;
}

/**
 * Splits shell text into tokens: an operator `{ op }`, or a word `{ value, raw, isPlain, inner }`. A redirection gives no
 * word. `isLost` after it: the text ends in an open quote or an open substitution.
 */
class Reader {
  constructor(text) {
    this.text = text;
    this.at = 0;
    this.heredocs = [];
    this.bodies = [];
    this.depth = 0;
    this.isLost = false;
    this.closerMap = null;
  }

  closers() {
    this.closerMap ??= closersOf(this.text);
    return this.closerMap;
  }

  match(pattern) {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.text)?.[0];
    if (found !== undefined) this.at += found.length;
    return found;
  }

  next() {
    return this.text[this.at];
  }

  isEnd() {
    return this.at >= this.text.length;
  }

  skipBlanks() {
    while (this.match(BLANK) !== undefined);
    this.match(COMMENT);
  }

  /** The tokens up to the end of the text; `isInner`: up to the `)` of a substitution. */
  tokens(isInner = false) {
    const out = [];
    let depth = 0;
    for (this.skipBlanks(); !this.isEnd(); this.skipBlanks()) {
      if (isInner && depth === 0 && this.next() === ")") return out;
      const token = this.token();
      if (!token) continue;
      if (token.op === "(") depth++;
      if (token.op === ")") depth--;
      out.push(token);
    }
    if (isInner) this.isLost = true;
    return out;
  }

  token() {
    const redirection = this.match(REDIRECTION);
    if (redirection !== undefined) return this.target(redirection);
    if (this.text.startsWith("((", this.at)) {
      const end = arithmeticEnd(this.text, this.at + 2, this.closers());
      if (end !== -1) return this.arithmetic(end);
    }
    const op = this.match(OPERATOR);
    if (op === "\n") this.skipBodies();
    return op === undefined ? this.word() : { op };
  }

  arithmetic(end) {
    const raw = this.text.slice(this.at, end);
    this.at = end;
    return { ...newWord(false), value: null, parts: [null], raw, clears: true };
  }

  /** The target of a redirection: null, or the substitutions in it. */
  target(redirection) {
    this.match(BLANK);
    if (this.isEnd() || (WORD_END.test(this.next()) && !this.isProcess())) return null;
    const { value, raw, inner } = this.word();
    if (/^\d*<<-?$/.test(redirection)) this.heredocs.push({ end: value ?? raw, hasTabs: redirection.endsWith("-") });
    return inner.length ? { isTarget: true, inner } : null;
  }

  isProcess() {
    return /^[<>]\(/.test(this.text.slice(this.at, this.at + 2));
  }

  /** Skips the bodies of the heredocs of the line that ends here. */
  skipBodies() {
    for (const { end, hasTabs } of this.heredocs.splice(0)) {
      const start = this.at;
      for (let isOpen = true; isOpen && !this.isEnd(); ) {
        const line = this.line();
        isOpen = (hasTabs ? line.replace(/^\t+/, "") : line) !== end;
      }
      this.bodies.push([start, this.at]);
    }
  }

  line() {
    const end = this.text.indexOf("\n", this.at);
    const line = this.text.slice(this.at, end === -1 ? undefined : end);
    this.at = end === -1 ? this.text.length : end + 1;
    return line;
  }

  word() {
    const start = this.at;
    const word = newWord(true);
    if (this.match(PROCESS) !== undefined) this.nested(() => this.substitution(word, true));
    while (!this.isEnd() && !WORD_END.test(this.next())) this.part(word);
    if (this.at === start) this.lose(); // no rule reads this text: the reader never stays at one place
    return { ...word, raw: this.text.slice(start, this.at) };
  }

  lose() {
    this.isLost = true;
    this.at = this.text.length;
  }

  /** Reads one part of a word that is not in quotes. */
  part(word) {
    const char = this.next();
    if (char === "~" && isHomePlace(word)) return this.tilde(word);
    if (!"\\'\"$`".includes(char)) {
      this.at++;
      return add(word, char);
    }
    word.isPlain = false;
    this.at++;
    if (char === "\\") return this.escape(word);
    if (char === "'") return add(word, this.until("'"));
    if (char === '"') return this.quoted(word);
    return char === "$" ? this.dollar(word, true) : this.backtick(word);
  }

  escape(word) {
    const char = this.next() ?? "";
    this.at += char.length;
    if (char !== "\n") add(word, char);
  }

  /** The text up to an end character, which is skipped; a backslash is a character. */
  until(end) {
    const at = this.text.indexOf(end, this.at);
    const text = this.text.slice(this.at, at === -1 ? undefined : at);
    this.isLost ||= at === -1;
    this.at = at === -1 ? this.text.length : at + 1;
    return text;
  }

  /** The text up to an end character, which is skipped; a backslash keeps the character after it. */
  untilEscaped(end) {
    const start = this.at;
    while (!this.isEnd() && this.next() !== end) this.at += this.next() === "\\" ? 2 : 1;
    this.isLost ||= this.isEnd();
    return this.text.slice(start, this.at++);
  }

  backtick(word) {
    this.untilEscaped("`");
    add(word, null);
  }

  /** Reads a part in double quotes: the shell still fills in `$` and a backtick. */
  quoted(word) {
    while (!this.isEnd() && this.next() !== '"') {
      const char = this.next();
      this.at++;
      if (char === "\\" && /[$`"\\\n]/.test(this.next() ?? "")) this.escape(word);
      else if (char === "$") this.dollar(word, false);
      else if (char === "`") this.backtick(word);
      else add(word, char);
    }
    this.isLost ||= this.isEnd();
    this.at++;
  }

  /** Reads what follows a `$`. In double quotes (`isBare` false) a substitution gives no tokens. */
  dollar(word, isBare) {
    const char = this.next();
    if (char === "(") {
      this.at++;
      return this.nested(() => this.substitution(word, isBare));
    }
    if (char === "{") return this.nested(() => this.braces(word, isBare));
    if (isBare && char === "'") return this.ansi(word);
    if (isBare && char === '"') return;
    const name = this.match(VARIABLE);
    if (name === undefined) add(word, "$");
    else addVariable(word, name, isBare);
  }

  /** Reads a nested part; a part that is too deep to read ends the text. */
  nested(read) {
    this.depth++;
    if (this.depth <= MAX_DEPTH) read();
    else this.stop();
    this.depth--;
  }

  stop() {
    this.isLost = true;
    this.at = this.text.length;
  }

  /** Reads a substitution after its `(`. */
  substitution(word, isBare) {
    add(word, null);
    const end = this.next() === "(" ? arithmeticEnd(this.text, this.at + 1, this.closers()) : -1;
    if (end !== -1) {
      word.clears = true;
      this.at = end;
      return;
    }
    const tokens = this.tokens(true);
    this.at++;
    this.isLost ||= tokens.some(isCase);
    if (isBare) for (const token of parens(tokens)) word.inner.push(token);
  }

  /** Reads `{ … }` of a variable; its value is not known. */
  braces(word, isBare) {
    const ignored = newWord(false);
    const start = this.at + 1;
    while (!this.isEnd() && this.next() !== "}") {
      const char = this.next();
      const isPart = '\\"$`'.includes(char) || (isBare && char === "'");
      if (isPart) this.part(ignored);
      else this.at++;
    }
    const body = this.isEnd() ? null : this.text.slice(start, this.at);
    this.isLost ||= body === null;
    this.at++;
    for (const token of ignored.inner) word.inner.push(token);
    addExpansion(word, body, isBare);
  }

  ansi(word) {
    this.at++;
    const text = this.untilEscaped("'");
    add(word, text.includes("\\") ? null : text);
  }

  tilde(word) {
    const name = this.match(TILDE);
    add(word, name === "~" ? homedir() : null);
  }
}

/**
 * A word. `parts`: its text in order, a string for a known text, null for a text that is not known, and `{ name,
 * isQuoted }` for a variable that the text names alone. `clears`: the word can set a variable of the shell.
 */
const newWord = (isPlain) => ({ value: "", isPlain, inner: [], parts: [], clears: false });

/** Adds a text to a word; a word with a text that is not known (null) is not known. */
function add(word, text) {
  word.value = word.value === null || text === null ? null : word.value + text;
  const last = word.parts.length - 1;
  if (typeof text === "string" && typeof word.parts[last] === "string") word.parts[last] += text;
  else word.parts.push(text);
}

/** Adds `${body}` to a word: a variable that is named alone gets its value from a walker that knows it. */
function addExpansion(word, body, isBare) {
  word.clears = word.clears || ASSIGNING_EXPANSION.test(body ?? "");
  if (body !== null && NAME.test(body)) addVariable(word, body, isBare);
  else add(word, null);
}

/** Adds a variable to a word: its value is not known here, but a walker that knows the variable can fill it in. */
function addVariable(word, name, isBare) {
  if (!NAME.test(name)) return add(word, null);
  add(word, null);
  word.parts[word.parts.length - 1] = { name, isQuoted: !isBare };
}

/** Whether a `~` is a folder here: at the start of a word or of the value of an assignment. */
const isHomePlace = ({ value, isPlain }) => isPlain && value !== null && value.replace(ASSIGNMENT, "") === "";

/** A `case` has a `)` with no `(`, so the folders after it are not known. */
const isCase = ({ value, isPlain }) => isPlain === true && value === "case";
const parens = (tokens) => [{ op: "(" }, ...tokens, { op: ")" }];

/**
 * Gives the folder that `cd target` or `git -C target` reaches.
 *
 * @param {string|null} dir The absolute folder of the step, null when it is not known.
 * @param {string|null} target A value of `words`.
 * @returns {string|null} The absolute folder, null when the text does not give it. A folder that is already the target
 *   and does not hold it again stays, because the shell can keep an earlier `cd`.
 * @example
 * folderAfter("/A", "sub") // "/A/sub"
 * folderAfter("/A", null) // null
 * folderAfter(null, "/B") // "/B"
 */
export function folderAfter(dir, target) {
  if (target === null || /[*?[{]/.test(target)) return null;
  if (target.startsWith("/")) return resolve(target);
  if (dir === null) return null;
  const next = resolve(dir, target);
  const isThere = dir.endsWith(`/${target.replace(/\/$/, "")}`);
  return isThere && !existsSync(next) ? dir : next;
}

const CHANGES = new Set(["cd", "pushd", "popd"]);

/** Whether `cd target` fails in a folder with the name of the target, where `folderAfter` stays. */
const isStay = (dir, next, target) => dir !== null && next === dir && resolve(dir, target) !== dir;

/** The folder after a step that changes it; null for each form but `cd <target>`. */
function folderAfterStep(dir, [name, ...rest]) {
  const targets = rest[0] === "--" ? rest.slice(1) : rest;
  const isLiteral = name === "cd" && targets.length === 1 && targets[0] !== "-" && (targets !== rest || !/^-/.test(targets[0] ?? ""));
  return isLiteral ? folderAfter(dir, targets[0]) : null;
}

const MAKERS = Symbol("makers");

/** Adds the folders that step `index` of the maker table makes, and each parent of them, to a tree of parts; each node keeps the numbers of its makers, in order. */
function addMade(made, { words, dir }, index) {
  for (const path of madeBy(words, dir)) {
    let node = made;
    for (const part of folderPartsOf(path)) {
      node = node.get(part) ?? node.set(part, new Map([[MAKERS, []]])).get(part);
      const makers = node.get(MAKERS);
      if (makers.at(-1) !== index) makers.push(index);
    }
  }
}

/**
 * The pipes around a step: the earlier stages of the pipe of `list`, then the chain `outer` of the frames around it.
 * `min` and `max`: the first step of all earlier stages and the first step after them, so most checks need no walk.
 */
function pipeChain(list, outer) {
  if (list.pipeStart === undefined) return outer;
  return { start: list.pipeStart, end: list.stageStart, next: outer, min: Math.min(list.pipeStart, outer?.min ?? Infinity), max: Math.max(list.stageStart, outer?.max ?? -Infinity) };
}

/** Whether step `i` is in an earlier stage of one of the pipes of a chain. */
function isInChain(i, chain) {
  for (let at = chain; at !== null; at = at.next) if (i >= at.start && i < at.end) return true;
  return false;
}

/** The parts of an absolute path: a made folder and each parent of it are the nodes of one tree of parts. */
const folderPartsOf = (path) => path.split("/").filter(Boolean);

const MAKER_VALUES = new Set(["-b", "-B", "-c", "-m", "-o", "--branch", "--depth", "--filter", "--initial-branch", "--mode", "--origin", "--reason", "--template"]);

/** The folder that a git step runs in, after its `-C` options, and the index of its verb; null folder when it is not known. */
function gitFrame(words, dir) {
  let at = 1;
  let here = dir;
  while (/^-/.test(words[at] ?? "")) {
    if (words[at] === "-C") here = folderAfter(here, words[at + 1] ?? null);
    at += /^-[cC]$/.test(words[at]) ? 2 : 1;
  }
  return { at, here };
}

/** The name that `git clone` gives to a folder: the last part of the URL. */
const cloneName = (url) => url.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop();

/** The maker verb of a step, the folder it runs in and where its arguments start; null when the step is no maker. */
function makerOf(words, dir) {
  if (words[0] === "mkdir") return { verb: "mkdir", here: dir, from: 1 };
  if (words[0] !== "git") return null;
  const { at, here } = gitFrame(words, dir);
  const isAdd = words[at] === "worktree" && words[at + 1] === "add";
  const verb = isAdd ? "add" : words[at];
  return ["add", "clone", "init"].includes(verb) && here !== null ? { verb, here, from: at + (isAdd ? 2 : 1) } : null;
}

/** The folders that a maker step can make (`mkdir`, `git worktree add`, `git clone`, `git init`): each word that is no option. */
function madeBy(words, dir) {
  const maker = dir === null ? null : makerOf(words, dir);
  if (maker === null) return [];
  const rest = words.slice(maker.from);
  const paths = rest.filter((word, i) => word && !word.startsWith("-") && !MAKER_VALUES.has(rest[i - 1]));
  return [...paths, ...(maker.verb === "clone" ? paths.map(cloneName) : [])].map((path) => resolve(maker.here, path));
}

/** A shell word at the start of a step: what it opens, closes or only marks; the words after it are the command. */
const KEYWORDS = new Map([
  ["if", { open: "if" }],
  ["while", { open: "loop" }],
  ["until", { open: "loop" }],
  ["{", { open: "group" }],
  ["else", { branch: "if" }],
  ["elif", { branch: "if" }],
  ["fi", { close: "if" }],
  ["done", { close: "loop" }],
  ["}", { close: "group" }],
  ["!", { not: true }],
  ...["then", "do", "time"].map((name) => [name, {}]),
]);

/** A new list of steps. `pipeStart` and `stageStart`: the step numbers where its pipe and the current stage of that pipe start. */
const newList = ({ moves, steps }) => ({ moves, isNot: false, before: ";", isOnlyCd: true, isUnsure: false, isGone: false, isStayed: false, isMoved: false, isSure: true, passed: undefined, pipeStart: undefined, stageStart: steps?.length ?? 0 });

/** Walks the tokens of a command, in the order of the text, and gives each step its folder. */
class Walker {
  /** `moving`: the loops that change the folder, by their number; a pass of such a loop can start in any folder. */
  constructor(cwd, moving, exists) {
    this.exists = exists;
    this.dir = cwd;
    this.moving = moving;
    this.loops = 0;
    this.moves = 0;
    this.frames = [];
    this.list = newList(this);
    this.isFunction = false;
    this.isLost = false;
    this.isBlind = false;
    this.blindFrom = 0;
    this.steps = [];
    this.mayNotRun = new Set();
    this.made = new Map();
    this.namedSteps = 0;
    this.vars = new Map();
    this.isVarsOff = false;
  }

  walk(tokens) {
    let step = [];
    for (let i = 0; i < tokens.length; i++) {
      const { op } = tokens[i];
      if (op === undefined) step.push(tokens[i]);
      else if (op === "(" && tokens[i + 1]?.op === ")") {
        const isArray = ASSIGNMENT.test(step.at(-1)?.raw ?? "");
        this.isFunction = !isArray;
        step = isArray ? step : [];
        i++;
      } else {
        const isContinued = op === "\n" && step.length === 0 && ["&&", "||", "|", "|&"].includes(this.list.before);
        this.step(step, op);
        if (!isContinued) this.operator(op);
        step = [];
      }
    }
    this.step(step, ";");
  }

  /** Walks one step; `after` is the operator that ends it. */
  step(tokens, after) {
    this.isVarsOff ||= this.isFunction;
    for (const { inner } of tokens) if (inner.length) this.walkInner(inner);
    const all = tokens.filter((t) => !t.isTarget);
    let first = 0;
    while (first < all.length && this.keyword(all[first], after)) first++;
    const words = all.slice(first);
    if (!words.length) return;
    if (words[0].isPlain && /^(for|select)$/.test(words[0].value)) this.open("loop");
    if (isCase(words[0])) this.blind();
    this.emit(words, after);
  }

  /** Walks the steps of a substitution: they run in a shell of their own. */
  walkInner(tokens) {
    const { dir, list, moves, isFunction, vars } = this;
    this.list = newList(this);
    this.isFunction = false;
    this.vars = new Map();
    this.walk(tokens);
    Object.assign(this, { dir, list, moves, isFunction, vars });
  }

  /** Whether a word is a shell word, which is not in the words of a step. */
  keyword({ value, isPlain }, after) {
    const keyword = isPlain ? KEYWORDS.get(value) : undefined;
    if (!keyword) return false;
    if (keyword.not) this.list.isNot = true;
    if (keyword.open) this.open(keyword.open);
    if (keyword.branch) this.branch(keyword.branch);
    if (keyword.close) this.close(keyword.close, after);
    return true;
  }

  /**
   * Stops the reading of folders: for the steps after this one, and for each step of the loops around it. A blind
   * walker never closes a frame, so only the frames after the last call are new: one pass over each frame in total.
   */
  blind() {
    this.isBlind = true;
    for (let i = this.blindFrom; i < this.frames.length; i++) if (this.frames[i].kind === "loop") this.moving.add(this.frames[i].loop);
    this.blindFrom = this.frames.length;
  }

  emit(tokens, after) {
    const count = tokens.findIndex((t) => !ASSIGNMENT.test(t.raw));
    const own = count === -1 ? tokens : tokens.slice(0, count);
    const command = tokens.slice(own.length);
    const words = this.resolvedWords(command);
    const env = Object.fromEntries(own.map(({ raw, value }) => [raw.match(/^\w+/)[0], value === null ? null : value.replace(ASSIGNMENT, "")]));
    this.track(tokens, own, command, after);
    if (!this.isSureToRun()) this.mayNotRun.add(this.steps.length);
    this.steps.push({ words, env, raw: tokens.map((t) => t.raw).join(" "), dir: this.isBlind ? null : this.dir });
    if (CHANGES.has(words[0])) this.change(words, after);
    else this.list.isOnlyCd = false;
  }

  /** Whether the variables of the command are the same for each run of this step: not in a body, a function or a blind text. */
  isVarsSure() {
    return !this.isVarsOff && !this.isBlind && !this.isFunction && this.frames.length === 0;
  }

  /** The text of a word with the variables that the command assigned; null when it is not known. */
  resolve({ value, parts }) {
    if (value !== null) return value;
    let text = "";
    for (const part of parts) {
      const known = typeof part === "string" || part === null ? part : this.variable(part);
      if (known === null || known === undefined) return null;
      text += known;
    }
    return text;
  }

  /** The value of a variable in a word: null when it is not known or when the shell would split or expand it. */
  variable({ name, isQuoted }) {
    const value = this.isVarsSure() ? this.vars.get(name) : undefined;
    return value === undefined || (!isQuoted && /[\s*?[{]/.test(value)) ? null : value;
  }

  /** The words of a step; only the target of `cd`, `pushd` and `git -C` gets the variables that the command assigned. */
  resolvedWords(tokens) {
    const words = tokens.map((t) => t.value);
    if (words[0] === "cd" || words[0] === "pushd") return tokens.map((t) => this.resolve(t));
    if (words[0] !== "git") return words;
    for (let at = 1; /^-/.test(words[at] ?? ""); at += /^-[cC]$/.test(words[at]) ? 2 : 1) {
      if (words[at] === "-C" && at + 1 < words.length) words[at + 1] = this.resolve(tokens[at + 1]);
    }
    return words;
  }

  /** Keeps the variables of the command: a literal assignment that is sure sets one; each other change forgets it. */
  track(tokens, own, command, after) {
    if (tokens.some((t) => t.clears)) this.vars.clear();
    const name = command[0]?.isPlain ? command[0].value : null;
    if (command.length === 0) return this.assign(own, after);
    if (name === "export") return this.assign(command.slice(1).filter((t) => ASSIGNMENT.test(t.raw)), after);
    if (name === null || FORGETTING.has(name)) this.vars.clear();
    if (name === null || BREAKING.has(name)) this.isVarsOff = true;
  }

  assign(assignments, after) {
    const isSure = this.isVarsSure() && this.list.before === ";" && ASSIGN_ENDS.has(after);
    for (const token of assignments) {
      const name = token.raw.match(/^\w+/)[0];
      const value = token.value === null ? null : token.value.replace(ASSIGNMENT, "");
      const isLiteral = isSure && !token.raw.startsWith(`${name}+=`) && value !== null && value !== "" && !/[*?[{]/.test(value);
      if (isLiteral) this.vars.set(name, value);
      else this.vars.delete(name);
    }
  }

  /** Changes the folder; a step of a pipe that is not the last one changes it for itself only. */
  change(words, after) {
    if (isPipe(after)) return;
    const { before } = this.list;
    this.moves++;
    const isRun = !isPipe(before) && before !== "||" && !this.list.isNot;
    const from = this.dir;
    this.dir = isRun ? folderAfterStep(from, words) : null;
    this.list.isGone ||= this.dir === null ? !isRun : !this.exists(this.dir) && !this.isMade(this.dir);
    this.markChange(this.list);
    this.list.isStayed ||= isStay(from, this.dir, words.at(-1));
  }

  /**
   * Whether an earlier step of the command makes the folder: a step of the maker table. Only a step that surely runs
   * makes one (isSureToRun), and a step of an earlier stage of a pipe that the step now read is in makes none: the
   * stages of a pipe run at the same time (T-20261215-8081).
   */
  isMade(dir) {
    for (; this.namedSteps < this.steps.length; this.namedSteps++) if (!this.mayNotRun.has(this.namedSteps)) addMade(this.made, this.steps[this.namedSteps], this.namedSteps);
    const parts = folderPartsOf(dir);
    const node = parts.length > 0 ? parts.reduce((at, part) => at?.get(part), this.made) : undefined;
    if (node === undefined) return false;
    const makers = node.get(MAKERS);
    const pipes = pipeChain(this.list, this.frames.at(-1)?.pipes ?? null);
    if (pipes === null || makers[0] < pipes.min || makers.at(-1) >= pipes.max) return true;
    return makers.some((i) => !isInChain(i, pipes));
  }

  /**
   * Whether the step now read surely runs: no `||` before it in its list, a `&&` only after steps that are each a `cd`
   * to a known folder, and the same for each group and subshell around it; never in an if, a loop or a function.
   * Each frame keeps `isSkippable` for itself and the frames around it, so the check reads the top frame only.
   */
  isSureToRun() {
    return !this.isFunction && this.list.isSure && !(this.frames.at(-1)?.isSkippable ?? false);
  }

  /** Notes in a list that a step of it changed the folder. After a `cd` that failed, the later steps of the list did not run. */
  markChange(list) {
    list.isMoved = true;
    list.isUnsure ||= list.isStayed || (list.before === "&&" && !list.isOnlyCd);
  }

  operator(op) {
    if (op === "(") return this.open("shell");
    if (op === ")") return this.close("shell", op);
    this.noteSure(op);
    this.notePipe(op);
    this.list.before = op;
    if (op === "||") this.afterBars();
    if (isInList(op)) return;
    if (op === "&" && this.moves !== this.list.moves) this.dir = null;
    else this.endList();
    this.list = newList(this);
  }

  /** Notes where the pipe of the list and its next stage start: a pipe operator keeps the pipe, another operator ends it. */
  notePipe(op) {
    if (isPipe(op)) this.list.pipeStart ??= this.list.stageStart;
    else this.list.pipeStart = undefined;
    this.list.stageStart = this.steps.length;
  }

  /** Notes whether the steps after an operator surely run: never after `||`; after `&&` only when each step before it is a `cd` to a known folder. */
  noteSure(op) {
    if (op === "||") this.list.isSure = false;
    if (op === "&&") this.list.isSure &&= this.list.isOnlyCd && !this.list.isGone && !this.list.isStayed;
  }

  /** Starts the steps after `||`: they run only when the list before them failed. */
  afterBars() {
    if (this.list.isOnlyCd) this.failedCd();
    if (this.list.isGone || this.list.isUnsure) this.dir = null;
  }

  /** Starts the steps that run only when the `cd` before them failed. */
  failedCd() {
    this.list.passed = this.dir;
    this.list.isOnlyCd = false;
    this.list.isMoved = false;
    this.dir = null;
  }

  /** Ends a list. A `cd` after `&&` ran only when the steps before it passed. */
  endList() {
    if (this.list.passed !== undefined && !this.list.isMoved) this.dir = this.list.passed;
    if (this.list.isUnsure || this.list.isGone) this.dir = null;
  }

  open(kind) {
    const isFunction = this.isFunction && kind !== "loop";
    const isSkippable = (this.frames.at(-1)?.isSkippable ?? false) || !["group", "shell"].includes(kind) || isFunction || !this.list.isSure;
    const pipes = pipeChain(this.list, this.frames.at(-1)?.pipes ?? null);
    this.frames.push({ kind, isFunction, isSkippable, dir: this.dir, moves: this.moves, list: this.list, loop: this.loops, pipes });
    const isMoving = kind === "loop" && this.moving.has(this.loops++);
    if (isFunction || isMoving) this.dir = null;
    this.isFunction = false;
    this.list = newList(this);
  }

  /** Starts another branch: the branch before it can have changed the folder. */
  branch(kind) {
    const frame = this.frames.at(-1);
    if (frame?.kind !== kind) this.isLost ||= !this.isBlind;
    else if (this.moves !== frame.moves) this.dir = null;
    this.list = newList(this);
  }

  close(kind, after) {
    if (this.isBlind) return;
    const frame = this.frames.at(-1);
    if (frame?.kind !== kind) {
      this.isLost = true;
      return;
    }
    this.frames.pop();
    this.endList();
    const isMoved = this.moves !== frame.moves;
    if (kind === "loop" && isMoved) this.moving.add(frame.loop);
    this.dir = folderAfterFrame(frame, { dir: this.dir, isMoved, after });
    if (kind === "shell") this.moves = frame.moves;
    if (kind !== "shell" && isMoved) this.markChange(frame.list);
    this.list = { ...frame.list, isOnlyCd: false, before: ";" };
  }
}

/** Commands that can set a variable of the shell: the variables are not known after them. */
const FORGETTING = new Set(["unset", "read", "declare", "typeset", "local", "readonly", "let", "printf", "mapfile", "readarray", "getopts", "for", "select", "command", "builtin", "set", "shift", "wait"]);
/** Commands that can run text that this reader does not see: no variable is known after them. */
const BREAKING = new Set(["eval", "source", ".", "function", "exec", "trap", "alias", "command", "builtin"]);
/** The operators after which an assignment is sure: the next step runs in the same shell after it. */
const ASSIGN_ENDS = new Set([";", "\n", "&&"]);

const isPipe = (op) => op === "|" || op === "|&";
const isInList = (op) => isPipe(op) || op === "&&" || op === "||";

/** The folder after a closed frame; null when its steps can have changed it or not. */
function folderAfterFrame({ kind, isFunction, dir, list }, { dir: last, isMoved, after }) {
  if (kind === "shell" || !isMoved) return dir;
  const isSure = kind === "group" && !isFunction && !isPipe(after) && !isPipe(list.before) && list.before !== "||";
  return isSure ? last : null;
}

/** Walks the tokens until the loops that change the folder are known: two times at most. */
function walkAll(tokens, cwd, exists, moving = new Set()) {
  const known = moving.size;
  const walker = new Walker(cwd, moving, exists);
  walker.walk(tokens);
  return moving.size === known ? walker : walkAll(tokens, cwd, exists, moving);
}

/**
 * Splits a shell command into its steps, and gives the folder of each step.
 *
 * @param {string} command The command as typed.
 * @param {string} cwd The absolute folder where the command starts.
 * @param {(path: string) => boolean} [exists] Whether a folder is on the disk. A folder that a `cd` cannot reach is not known after the list.
 * @returns {{ words: (string|null)[], env: Record<string, string|null>, raw: string, dir: string|null }[]} `words`: the
 *   words without quotes, null for a word that the shell fills in. `env`: the assignments before them. `raw`: the
 *   assignments and the words as typed. `dir`: the folder, null when it is not known.
 * @example
 * stepsOf('cd /B && git commit -m "a b"', "/A")[1]
 * // { words: ["git", "commit", "-m", "a b"], env: {}, raw: 'git commit -m "a b"', dir: "/B" }
 * stepsOf('cd "$X" && make', "/A")[1].dir // null
 */
export function stepsOf(command, cwd, exists = () => true) {
  const reader = new Reader(command);
  const { steps, isLost } = walkAll(reader.tokens(), cwd, exists);
  return reader.isLost || isLost ? steps.map((step) => ({ ...step, dir: null })) : steps;
}

/** The command without the bodies of its heredocs, where a word is text and the shell expands no glob. */
export function withoutHeredocs(command) {
  const reader = new Reader(command);
  reader.tokens();
  let text = "";
  let at = 0;
  for (const [start, end] of reader.bodies) {
    text += command.slice(at, start);
    at = end;
  }
  const isBodyLast = at === command.length && !command.endsWith("\n");
  return isBodyLast && at > 0 ? text.replace(/\n$/, "") : text + command.slice(at);
}
