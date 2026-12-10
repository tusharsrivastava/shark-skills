import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import fc from "fast-check";
import { arithmeticEnd, folderAfter, stepsOf, withoutHeredocs } from "./shell.mjs";

const CWD = "/A/work";
const read = (command) => stepsOf(command, CWD);
const isGit = (words, sub) => words[0] === "git" && words.includes(sub);
const gitSteps = (command, sub = "commit") => read(command).filter((s) => isGit(s.words, sub));
const commitDir = (command) => {
  const found = gitSteps(command);
  assert.equal(found.length, 1, `one commit step in ${JSON.stringify(command)}`);
  return found[0].dir;
};
const assertDirs = (table) => {
  for (const [command, dir] of table) assert.equal(commitDir(command), dir, command);
};
const wordsIn = (command) => read(command).map((s) => s.words);

// Round 2, rows R1 to R9 of section 2.2 of the architecture report (lane 1 F2, F3, O3, O5, Q2). A later round may not
// change one of these expectations without a decision id.
describe("stepsOf, the rows of the contract", () => {
  test("R1: a cd on its own line sets the folder", () => {
    assertDirs([
      ["cd /B\ngit commit -m x", "/B"],
      ['set -e\ncd "/B"\ngit add -A\ngit commit -m x', "/B"],
      ["echo start\ncd /B\ngit commit -m x", "/B"],
    ]);
  });
  test("R2: a quoted value with a space is one word", () => {
    const [first] = read('git -c user.name="A B" -c user.email=a@b commit -m x');
    assert.deepEqual([first.words, first.dir], [["git", "-c", "user.name=A B", "-c", "user.email=a@b", "commit", "-m", "x"], CWD]);
    const [dated] = read('GIT_AUTHOR_DATE="2026-01-01 10:00" git commit -m x');
    assert.deepEqual([dated.words, dated.env, dated.dir], [["git", "commit", "-m", "x"], { GIT_AUTHOR_DATE: "2026-01-01 10:00" }, CWD]);
    assert.deepEqual(read("git -c user.name='A B' push")[0].words.at(-1), "push");
    assert.deepEqual(read('GIT_SSH_COMMAND="ssh -i k" git push')[0].words, ["git", "push"]);
  });
  test("R3: a shift in arithmetic is no heredoc", () => {
    const steps = read("echo $((1<<k))\ngit commit -m x");
    assert.deepEqual(steps.map((s) => s.words), [["echo", null], ["git", "commit", "-m", "x"]]);
    assert.equal(commitDir("((n = 1<<k))\ngit commit -m x"), CWD);
    const shift = "echo $((1<<k))\ngit commit -m x";
    assert.equal(withoutHeredocs(shift), shift);
  });
  test("R4: a heredoc body holds no step", () => {
    assertDirs([["cat > n.md <<'EOF'\ngit commit -m x\nEOF\ncd /B && git commit -m x", "/B"]]);
  });
  test("R5: quoted text holds no step and no cd", () => {
    const steps = read('git commit -m "docs: run (cd ~/x && make)" && git push');
    assert.deepEqual(steps.map((s) => [s.words[1], s.dir]), [["commit", CWD], ["push", CWD]]);
  });
  test("R6: cd -- and ~ are literal folders", () => {
    assertDirs([["cd -- /B && git commit", "/B"]]);
    assert.equal(gitSteps("cd ~/x && git push", "push")[0].dir, join(homedir(), "x"));
    assert.equal(gitSteps("cd ~ && git push", "push")[0].dir, homedir());
  });
  test("R7: a folder that the text does not give is null", () => {
    assertDirs([
      ["pushd /B && git commit", null],
      ['cd "$WT" && git commit', null],
      ["cd - && git commit", null],
      ["cd && git commit", null],
      ["popd; git commit", null],
      ["cd ~bob/x && git commit", null],
      ["cd `pwd` && git commit", null],
    ]);
    const [step] = read('git -C "$(git rev-parse --show-toplevel)" commit');
    assert.deepEqual(step.words, ["git", "-C", null, "commit"]);
    assert.equal(folderAfter(step.dir, step.words[2]), null);
  });
  test("R8: a cd in parentheses ends with them", () => {
    assertDirs([["(cd /B && make) && git commit -m x", CWD], ["((cd /B && make) && make x) && git commit", CWD]]);
  });
  test("R9: an absolute cd after an unknown folder is known again", () => {
    assertDirs([['cd "$WT"\ncd /B\ngit commit', "/B"], ['cd "$WT"\ncd sub\ngit commit', null]]);
  });
});

describe("stepsOf, the words of a step", () => {
  test("a word is a run of quoted and bare parts", () => {
    assert.deepEqual(wordsIn(`git commit -m 'a'"b"c\\ d "x\\"y" ''`), [["git", "commit", "-m", "abc d", 'x"y', ""]]);
    assert.deepEqual(wordsIn("git commit \\\n  -m x"), [["git", "commit", "-m", "x"]]);
    assert.deepEqual(wordsIn("git commit -m 'two\nlines; git push'"), [["git", "commit", "-m", "two\nlines; git push"]]);
    assert.deepEqual(wordsIn("git commit -m $'a b'"), [["git", "commit", "-m", "a b"]]);
  });
  test("a word that the shell fills in is null; quotes and a backslash keep it literal", () => {
    assert.deepEqual(wordsIn('echo $A "x $B" ${C:-"}"} `d` $(e) ~bob $\'\\t\' \'$F\' \\$G "~/x" $'), [
      ["e"],
      ["echo", null, null, null, null, null, null, null, "$F", "$G", "~/x", "$"],
    ]);
  });
  test("redirections are no words, and their & and | end no step", () => {
    for (const c of ["make x >log 2>&1", "make x &> log", "make x >| log", "make x >>log </dev/null", 'make x <<< "git commit"', "make x 2>&-"]) assert.deepEqual(wordsIn(c), [["make", "x"]], c);
  });
  test("leading shell words and assignments are not in words", () => {
    assert.deepEqual(wordsIn("if ! A=1 make x; then time make y; else { make z; }; fi"), [["make", "x"], ["make", "y"], ["make", "z"]]);
    assert.deepEqual(wordsIn("while make x; do make y; done"), [["make", "x"], ["make", "y"]]);
  });
  test("an assignment is in env, also without a command; a value that the shell fills in is null", () => {
    const [own, step] = read('P=/x Q="$P/y"; R=~/z git commit');
    assert.deepEqual([own.words, own.env], [[], { P: "/x", Q: null }]);
    assert.deepEqual([step.words, step.env], [["git", "commit"], { R: join(homedir(), "z") }]);
    assert.deepEqual(wordsIn("git commit A=1"), [["git", "commit", "A=1"]]);
  });
  test("raw is the step as typed: quotes kept, one space between words, no redirection and no leading shell word", () => {
    assert.deepEqual(read("if CI=1  pytest -k 'a > b'   \"$X\" 2>&1 | tail -3; then :; fi").map((s) => s.raw), ["CI=1 pytest -k 'a > b' \"$X\"", "tail -3", ":"]);
  });
  test("a comment is no step, and its quote hides no step", () => {
    assert.deepEqual(wordsIn("# don't git push\ngit commit # it's done\ngit log a#b"), [["git", "commit"], ["git", "log", "a#b"]]);
  });
  test("a wildcard stays in its word", () => assert.deepEqual(wordsIn("git add *.py '*.py' {a,b}"), [["git", "add", "*.py", "*.py", "{a,b}"]]));
  test("steps split at each separator outside quotes", () => {
    assert.deepEqual(wordsIn("a && b || c; d\ne | f |& g & h"), ["a", "b", "c", "d", "e", "f", "g", "h"].map((w) => [w]));
  });
});

describe("stepsOf, heredocs and substitutions", () => {
  test("a heredoc in a quoted substitution holds no step, also with quotes in its body", () => {
    const steps = read("git commit -m \"$(cat <<'EOF'\nfix: it's \"x\" (cd /B; git push)\nEOF\n)\" && git push");
    assert.deepEqual(steps.map((s) => s.words), [["git", "commit", "-m", null], ["git", "push"]]);
  });
  test("a heredoc operator in quotes or in a comment starts no heredoc", () => {
    for (const c of ['echo "a <<EOF"\ngit commit', "echo 'a <<EOF'\ngit commit", "# cat <<EOF\ngit commit", "cat <<<EOF\ngit commit"]) {
      assert.equal(commitDir(c), CWD, c);
      assert.equal(withoutHeredocs(c), c);
    }
  });
  test("each heredoc form ends at its own line", () => {
    for (const c of ["cat <<EOF\nx\nEOF\ngit commit", "cat <<-EOF\n\tx\n\tEOF\ngit commit", "cat <<\\E-1\ny\nE-1\ngit commit", "cat <<A <<'B C'\nA1\nA\nb\nB C\ngit commit"]) assert.equal(commitDir(c), CWD, c);
    assert.deepEqual(wordsIn("cat <<EOF\ngit commit"), [["cat"]]);
  });
  test("a heredoc keeps the rest of its own line", () => {
    assert.deepEqual(wordsIn("cat <<EOF | tee f && git commit\nx\nEOF"), [["cat"], ["tee", "f"], ["git", "commit"]]);
  });
  test("withoutHeredocs removes the body and its end line only", () => {
    assert.equal(withoutHeredocs("cat <<EOF\nx\nEOF\ngit push\n"), "cat <<EOF\ngit push\n");
    assert.equal(withoutHeredocs("cat <<EOF\nx\nEOF"), "cat <<EOF");
    assert.equal(withoutHeredocs("cat <<EOF\nx"), "cat <<EOF");
    assert.equal(withoutHeredocs(""), "");
  });
  test("a step in a bare substitution is a step, and its cd ends with it", () => {
    assertDirs([["out=$(git commit -m x)", CWD], ["x=$(cd /B && pwd); git commit", CWD], ["out=$(cd /B && git commit)", "/B"], ["diff <(cd /B && ls) f; git commit", CWD]]);
    assert.deepEqual(wordsIn("git -C $(git rev-parse --show-toplevel) commit").at(-1), ["git", "-C", null, "commit"]);
  });
  test("a nested substitution is one word", () => {
    assert.deepEqual(wordsIn('echo "$(a "$(b ")")" ")")" && git commit'), [["echo", null], ["git", "commit"]]);
  });
});

// Each of these has more than one possible folder, so the answer is null.
describe("stepsOf, a cd that the shell can skip or repeat", () => {
  test("a cd after || or in an if, and what follows it", () => {
    assertDirs([
      ["test -d /B || cd /C; git commit", null],
      ["cd /B || exit 1; git commit", "/B"],
      ["cd /B || { echo no; exit 1; }\ngit commit", "/B"],
      ["cd /B || git commit", null],
      ["cd /B || if make; then cd /C; fi; git commit", null],
      ["cd /B || cd /C; git commit", null],
      ["cd /B || { cd /C; git commit; }", "/C"],
      ["cd /B && make || git commit", "/B"],
      ["if test x; then cd /B; fi; git commit", null],
      ["if test x; then cd /B; git commit; fi", "/B"],
      ["if test x; then cd /B; else git commit; fi", null],
      ["if test x; then (cd /B && make); fi; git commit", CWD],
      ["if test x; then make; fi; git commit", CWD],
      ["test x || { cd /B; }; git commit", null],
    ]);
  });
  test("a cd after && holds in its chain only", () => {
    assertDirs([
      ["make && cd /B && git commit", "/B"],
      ["make && cd /B; git commit", null],
      ["make && { cd /B; }; git commit", null],
      ["cd /B && cd sub\ngit commit", "/B/sub"],
      ["cd /B && make; git commit", "/B"],
    ]);
  });
  test("a loop that moves can start anywhere", () => {
    assertDirs([
      ["for d in a b; do git commit; cd sub; done", null],
      ["for d in a b; do cd sub && git commit; done", null],
      ["for d in a b; do cd /B && git commit; cd sub; done", "/B"],
      ["for d in a b; do (cd sub && git commit); done", "/A/work/sub"],
      ["while read d; do cd /B; done; git commit", null],
      ["for ((i = 0; i < 3; i++)); do git commit; done", CWD],
    ]);
  });
  test("a cd in a pipe or in the background", () => {
    assertDirs([
      ["cd /B | cat; git commit", CWD],
      ["echo x | cd /B; git commit", null],
      ["cd /B & git commit", null],
      ["cd /B && make & git commit", null],
      ["make & git commit", CWD],
      ["{ cd /B; make; } | tail; git commit", null],
      ["{ cd /B; make; }; git commit", "/B"],
      ["cd /B &&\n git commit", "/B"],
    ]);
  });
  test("a function body runs in an unknown folder", () => {
    assertDirs([
      ["go() { cd /B; }; go; git commit", null],
      ['go() { cd "$1"; }\ngo /B\ngit commit', null],
      ["f() { git commit; }; f", null],
      ["f() { make; }; git commit", CWD],
      ["list=(); (git commit)", CWD],
    ]);
  });
  test("a target with a wildcard, more than one word or an option is not known", () => {
    for (const cd of ["cd /B*", "cd /{B,C}", "cd /B /C", "cd -P /B", "cd --", "cd -- -"]) assert.equal(commitDir(`${cd}; git commit`), null, cd);
  });
  test("a text that the reader cannot follow has no known folder", () => {
    assertDirs([
      ["case $x in a) cd /B;; esac; git commit", null],
      ["(cd /B; case $x in a) git commit;; esac)", null],
      ["git commit; case $x in a) cd /B;; esac", CWD],
      ["for d in a b; do git commit; case $d in a) cd /B;; esac; done", null],
      ["x=$(case $y in a) echo;; esac); git commit", null],
      ["make); git commit", null],
      ["git commit; fi", null],
      ["git commit -m 'open", null],
      ['git commit -m "$(open', null],
    ]);
  });
});

describe("folderAfter", () => {
  test("an absolute path, a relative one, the root, and a folder that is already the target", () => {
    assert.equal(folderAfter(CWD, "/B/"), "/B");
    assert.equal(folderAfter(CWD, "../x"), "/A/x");
    assert.equal(folderAfter(CWD, "/"), "/");
    assert.equal(folderAfter("/A/work", "work"), "/A/work");
  });
  test("null: the folder or the target is not known", () => {
    for (const [dir, target] of [[null, "sub"], [CWD, null], [CWD, "a*"]]) assert.equal(folderAfter(dir, target), null);
    assert.equal(folderAfter(null, "/B"), "/B");
  });
});

// Review round 3, lane 1 F1: the reader never stays at one place. In a process, so that a hang fails.
describe("odd characters", () => {
  test("each character that JavaScript calls a blank, or no one, is part of a word or a separator", () => {
    const code = `
      import { stepsOf, withoutHeredocs } from ${JSON.stringify(new URL("./shell.mjs", import.meta.url).href)};
      for (let i = 0; i < 0x10000; i++) for (const c of [String.fromCharCode(i), "a" + String.fromCharCode(i) + "b", "x >" + String.fromCharCode(i)]) { stepsOf(c, "/w"); withoutHeredocs(c); }
    `;
    assert.equal(spawnSync("node", ["--max-old-space-size=1024", "--input-type=module", "-e", code], { timeout: 20_000 }).status, 0);
  });
});

describe("cost", () => {
  test("a long command is read in linear time", () => {
    for (const c of ["(".repeat(5000), "$(".repeat(2000), "((".repeat(3000), "cat <<E\n".repeat(3000), "`".repeat(9999), "if ".repeat(9999), "for x in a; do cd b; ".repeat(2000), "a ".repeat(50000)]) {
      const ms = fastest(() => {
        read(c);
        withoutHeredocs(c);
      }, 3);
      assert.ok(ms < 1000, `${c.slice(0, 20)}: ${ms.toFixed(0)} ms (fastest of 3 runs)`);
    }
  });
});

const LONG = 100_000;
const SHORT = 20_000;
const shapesOf = (n) => ({
  paren: "(".repeat(n),
  substitutions: "x" + "$(a)".repeat(n / 4),
  arithmetic: "((a;".repeat(n / 4),
  steps: "a;".repeat(n / 2),
  make: "make test-a;".repeat(n / 12),
  words: "node --test " + "a ".repeat(n / 2),
  cases: "while a;do case b in x) c;; esac;".repeat(n / 34),
  cds: "cd nope;git add a;".repeat(n / 18),
  commits: "git commit -m x;".repeat(n / 16),
  heredocs: "cat <<A;".repeat(n / 8) + "\n" + "x\n".repeat(n / 2),
  heads: "cat <<A\nA\n".repeat(n / 10),
  braces: "${a}".repeat(n / 4),
  quoted: '"$(a)"'.repeat(n / 6),
  groups: "{ a; ".repeat(n / 5),
  // T-20261202-c4a8: a long run of "!" or of "{" with no command after it.
  bangs: "! ".repeat(n / 2),
  opens: "{ ".repeat(n / 2),
  loops: "for x in a; do cd b; ".repeat(n / 20),
  missing: "cd /nope && git add a;".repeat(n / 22),
  made: "mkdir " + "a ".repeat(n / 4) + ";" + "cd /nope;".repeat(n / 18),
  makers: "mkdir d;git worktree add -b x w;git clone u r;git init n;cd /nope;".repeat(n / 65),
  deep: "mkdir -p " + "a/".repeat(n / 4) + ";cd /nope;" + "git -C " + "a/".repeat(n / 4) + " init n;cd n;",
});
const LONG_SHAPES = shapesOf(LONG);
const SHORT_SHAPES = shapesOf(SHORT);

/** The fastest of `runs` runs in ms, after one warm-up run: load only adds time, so the minimum is the least noise. */
function fastest(run, runs = 5) {
  run();
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

// A ratio, not a fixed time: a fixed 1 s limit failed under load (the timed tests in the task store). 5 times the
// characters takes about 5 times as long when the reader is linear, and about 25 times when it is quadratic.
const MAX_RATIO = 12;
const FLOOR_MS = 2;
// Noise made one ratio too high (14.4 for a linear shape on a CI runner, 2026-12-03); the fuzz test below tries again.
const TRIES = 3;

describe("the reader takes linear time", () => {
  for (const name of Object.keys(LONG_SHAPES)) {
    const grows = (run) => {
      const ratio = fastest(() => run(LONG_SHAPES[name])) / Math.max(fastest(() => run(SHORT_SHAPES[name])), FLOOR_MS);
      assert.ok(ratio < MAX_RATIO, `${name}: ${LONG} characters took ${ratio.toFixed(1)} times as long as ${SHORT} (fastest of 5 runs each)`);
    };
    test(`${name}: ${LONG} characters take at most ${MAX_RATIO} times as long as ${SHORT}`, () =>
      grows((command) => {
        read(command);
        withoutHeredocs(command);
      }));
    test(`${name}: ${LONG} characters take at most ${MAX_RATIO} times as long as ${SHORT}, with folders that are not there`, () =>
      grows((command) => stepsOf(command, CWD, () => false)));
  }
});

const scanEnd = (text, at) => {
  let depth = 2;
  for (let i = at; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] !== ")") continue;
    depth--;
    if (depth === 1) return text[i + 1] === ")" ? i + 2 : -1;
  }
  return -1;
};

describe("the arithmetic end is the same as the scan", () => {
  test("5,000 seeded paren texts give the end of the first scan at each place", () => {
    let seed = 7;
    const random = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
    for (let n = 0; n < 5000; n++) {
      let text = "";
      for (let i = 0; i < 24; i++) text += "(()) a"[random(6)];
      for (let at = 0; at + 1 < text.length; at++) {
        if (text.startsWith("((", at)) assert.equal(arithmeticEnd(text, at + 2), scanEnd(text, at + 2), JSON.stringify([text, at]));
      }
    }
  });
});

const FOLDERS = new Set(["/A/work", "/A/work/sub", "/A"]);
const existing = (path) => FOLDERS.has(path);
const dirsOf = (command, exists = existing) => stepsOf(command, CWD, exists).filter((s) => s.words[0] === "p").map((s) => s.dir);

describe("a cd to a folder that is not there", () => {
  test("S1: a step after a failed cd with `;` or a line end has no known folder", () => {
    for (const command of ["cd nope; p", "cd nope\np", "cd nope\r\np", "cd sub && cd nope; p", "cd sub\ncd nope\np", "cd nope || cd nope; p"]) {
      assert.deepEqual(dirsOf(command), [null], JSON.stringify(command));
    }
  });
  test("S2: the steps joined to the failed cd by `&&` never run, so their folder stays", () => {
    assert.deepEqual(dirsOf("cd /nope && p"), ["/nope"]);
    assert.deepEqual(dirsOf("cd nope && p"), ["/A/work/nope"]);
  });
  test("S1: a step after a failed cd with `||` later in the list, or after a subshell and a line end, has no known folder", () => {
    for (const command of ["cd nope && true || p", "cd nope && { true; } || p", "cd nope && ( true ) || p", "cd nope && ( true )\np", "cd nope && true | true || p"]) {
      assert.deepEqual(dirsOf(command), [null], JSON.stringify(command));
    }
  });
  test("a step after `||` or after a subshell and a line end keeps a folder that is there", () => {
    for (const command of ["cd sub && true || p", "cd sub && ( true )\np", "true && ( true )\ncd sub\np", "cd sub &&\np", "cd sub && ( true ) &&\np"]) {
      assert.deepEqual(dirsOf(command), ["/A/work/sub"], JSON.stringify(command));
    }
  });
  test("a folder that is there stays known, and a stepsOf without the disk reads each folder as there", () => {
    assert.deepEqual(dirsOf("cd sub; p"), ["/A/work/sub"]);
    assert.deepEqual(stepsOf("cd nope; p", CWD).map((s) => s.dir), [CWD, "/A/work/nope"]);
  });
  test("S3: a folder that an earlier step of the command makes stays known", () => {
    assert.deepEqual(dirsOf("mkdir d; cd d; p"), ["/A/work/d"]);
    assert.deepEqual(dirsOf("git worktree add ../w\ncd ../w\np"), ["/A/w"]);
  });
  test("S3: a folder that a maker step makes stays known, in each form", () => {
    assert.deepEqual(dirsOf("mkdir -p x/y && cd x && p"), ["/A/work/x"]);
    assert.deepEqual(dirsOf("mkdir a1 b1; cd a1; p"), ["/A/work/a1"]);
    assert.deepEqual(dirsOf("git clone u r; cd r; p"), ["/A/work/r"]);
    assert.deepEqual(dirsOf("git clone https://h/o/n.git; cd n; p"), ["/A/work/n"]);
    assert.deepEqual(dirsOf("git init n; cd n; p"), ["/A/work/n"]);
    // A word that the shell fills in, or an option that the table does not know, hides no path (review of 4cc9ad9, F2).
    assert.deepEqual(dirsOf('git worktree add ../w -b "$B"\ncd ../w\np'), ["/A/w"]);
    assert.deepEqual(dirsOf('git clone "$URL" r\ncd r\np'), ["/A/work/r"]);
    assert.deepEqual(dirsOf("git clone --filter blob:none u r; cd r; p"), ["/A/work/r"]);
    assert.deepEqual(dirsOf("git clone --filter blob:none https://h/o/n.git; cd n; p"), ["/A/work/n"]);
    assert.deepEqual(dirsOf('mkdir -p "$T" d; cd d; p'), ["/A/work/d"]);
  });
  test("a word that only names a folder does not make it", () => {
    assert.deepEqual(dirsOf("echo nope; cd nope; p"), [null]);
    assert.deepEqual(dirsOf("cd /abs/nope && npm test -- .\ncd /abs/nope\np"), [null]);
  });
  test("a maker reads its path against -C and skips a branch name", () => {
    assert.deepEqual(dirsOf("git -C /B worktree add w; cd /B/w; p"), ["/B/w"]);
    assert.deepEqual(dirsOf("git worktree add -b nope ../w; cd nope; p"), [null]);
    assert.deepEqual(dirsOf("git worktree add -B x ../w; cd ../w; p"), ["/A/w"]);
  });
  test("a cd that repeats a missing folder does not make it known", () => {
    assert.deepEqual(dirsOf("cd /nope; cd /nope; p"), [null]);
  });
  // Found by a fuzz oracle (T-20261202-3f1e): the mkdir did not run, so it made neither /nope/new nor /nope.
  test("a maker step after a cd to a missing folder makes nothing", () => {
    assert.deepEqual(dirsOf("cd /nope && mkdir new; cd /nope; p"), [null]);
    assert.deepEqual(dirsOf("cd /nope && mkdir new; cd /nope/new; p"), [null]);
    assert.deepEqual(dirsOf("cd /nope && git init n; cd /nope; p"), [null]);
  });
  // CI 2026-12-05, the fuzz oracle with seed -331224747: a maker that the shell can skip makes nothing for sure.
  test("a maker step that the shell can skip makes nothing", () => {
    assert.deepEqual(dirsOf("false && mkdir new; cd new; p"), [null]);
    assert.deepEqual(dirsOf("true && false && mkdir new; cd new; p"), [null]);
    assert.deepEqual(dirsOf("if false; then mkdir new; fi; cd new; p"), [null]);
    assert.deepEqual(dirsOf("for i in; do mkdir new; done; cd new; p"), [null]);
    assert.deepEqual(dirsOf("false || mkdir new; cd new; p"), [null]);
    assert.deepEqual(dirsOf("false && { mkdir new; }; cd new; p"), [null]);
    assert.deepEqual(dirsOf("x=$(cd /nope && pwd) && mkdir -p new/x; cd new/x || p"), [null]);
  });
  test("a maker step that surely runs still makes its folder", () => {
    assert.deepEqual(dirsOf("cd sub && mkdir new; cd new; p"), ["/A/work/sub/new"]);
    assert.deepEqual(dirsOf("( mkdir new ); cd new; p"), ["/A/work/new"]);
    assert.deepEqual(dirsOf("mkdir new | true; cd new; p"), ["/A/work/new"]);
  });
});

describe("a cd that the shell can skip", () => {
  test("a cd that the shell can skip gives no folder after two bars", () => {
    assert.deepEqual(dirsOf("false && cd sub || p"), [null]);
    assert.deepEqual(dirsOf("true && cd sub || p; p"), [null, null]);
  });
  test("a cd in a list with a negation gives no folder", () => {
    assert.deepEqual(dirsOf("! cd nope && p"), [null]);
    assert.deepEqual(dirsOf("! cd sub; p"), [null]);
  });
});

const hasBash = spawnSync("bash", ["--version"]).status === 0;
const SEEDS = [101, 202, 303];
const SCRIPTS = 200;
const FOLDER_WORDS = ["a", "b", "a/b", "..", "nope", "ROOT/a", "/nope", "new", "new/x", ".", "b/", "a\r"];

/** One random script of `cd`, `mkdir`, `true`, `false`, functions, pipes, loops, substitutions and the probe `p`. */
function scriptMaker(seed) {
  let state = seed;
  let id = 0;
  let root = "";
  const random = (n) => ((state = (state * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const pick = (list) => list[random(list.length)];
  const folder = () => pick(FOLDER_WORDS).replace("ROOT", root);
  const atoms = [
    [9, () => `cd ${folder()}`],
    [1, () => `! cd ${folder()}`],
    [2, () => `mkdir ${pick(["new", "-p new/x", "nope", "a"])} 2>/dev/null`],
    [1, () => `echo ${folder()} >/dev/null`],
    [1, () => `f() { cd ${folder()}; }`],
    [1, () => "f"],
    [1, () => `cd ${folder()} | true`],
    [1, () => `true | cd ${folder()}`],
    [1, () => `for i in 1 2; do cd ${folder()}; p ${id++}; done`],
    [1, () => `x=$(cd ${folder()} && pwd)`],
    [1, () => `while false; do cd ${folder()}; done`],
    [1, () => `cd ${folder()} &`],
    [2, () => "true"],
    [2, () => "false"],
    [4, () => `p ${id++}`],
  ].flatMap(([weight, make]) => Array(weight).fill(make));
  const group = (depth) =>
    pick([
      () => `( ${script(depth - 1)} )`,
      () => `{ ${script(depth - 1)}; }`,
      () => `if ${script(depth - 1)}; then ${script(depth - 1)}; fi`,
      () => `if ${script(depth - 1)}; then ${script(depth - 1)}; else ${script(depth - 1)}; fi`,
      () => `! { ${script(depth - 1)}; }`,
    ])();
  const script = (depth) => {
    let text = depth > 0 && random(4) === 0 ? group(depth) : pick(atoms)();
    for (let more = random(4); more > 0; more--) text += pick([" && ", " || ", "; ", "\n", " && ", " | "]) + (depth > 0 && random(5) === 0 ? group(depth) : pick(atoms)());
    return text;
  };
  return (folderOfScript) => ((id = 0), (root = folderOfScript), script(2));
}

/** A test folder 8 levels down in `base`: a script that goes up with `cd ..` stays in `base`. */
const sandbox = (base, name) => join(base, name, ..."12345678");

const isFolder = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The folder that bash gives to each probe of a script, as sets: a probe in a loop can run more than once. */
function bashFolders(command, root) {
  const run = spawnSync("bash", ["-c", `p(){ printf '%s\\t%s\\0' "$1" "$PWD"; }\n${command}`], { cwd: root, encoding: "utf8", timeout: 5000 });
  const real = new Map();
  for (const line of run.stdout.split("\0").filter(Boolean)) {
    const [key, dir] = line.split("\t");
    real.set(key, (real.get(key) ?? new Set()).add(dir));
  }
  return real;
}

/** The probes of a script that the reader knows and bash ran: how many, and the ones where the folders differ. */
function compareWithBash(command, root) {
  // The reader reads the disk before bash runs the command, as the hook does: a mkdir of bash must not help it.
  const steps = stepsOf(command, root, isFolder).filter((s) => s.words[0] === "p");
  const real = bashFolders(command, root);
  const compared = steps.filter((step) => step.dir !== null && real.has(step.words[1]));
  const wrong = compared.filter((step) => real.get(step.words[1]).size !== 1 || !real.get(step.words[1]).has(step.dir));
  return { total: steps.length, known: compared.length, wrong: wrong.map((step) => ({ command, reader: step.dir, bash: [...real.get(step.words[1])] })) };
}

describe("oracle: a known folder is the folder of the shell", { skip: hasBash ? false : "bash is not installed: the oracle compares the reader with it" }, () => {
  test(`oracle, wide: ${SEEDS.length} seeds of ${SCRIPTS} scripts, each known folder is the PWD of bash, and at least 10 % are known`, () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "shell-oracle-")));
    try {
      const wrong = [];
      let known = 0;
      let total = 0;
      for (const seed of SEEDS) {
        const nextScript = scriptMaker(seed);
        for (let n = 0; n < SCRIPTS; n++) {
          const root = sandbox(base, `${seed}-${n}`);
          for (const name of ["a/b", "b", "a/a"]) mkdirSync(join(root, name), { recursive: true });
          const result = compareWithBash(nextScript(root), root);
          known += result.known;
          total += result.total;
          wrong.push(...result.wrong);
          rmSync(join(base, `${seed}-${n}`), { recursive: true, force: true });
        }
      }
      assert.deepEqual(wrong.slice(0, 3), []);
      assert.ok(known * 10 >= total, `${known} of ${total} folders are known`);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("stepsOf, a literal assignment in the same command", () => {
  test("a literal assignment resolves a later cd, pushd and git -C target", () => {
    assertDirs([
      ["P=/B; cd $P && git commit -m x", "/B"],
      ['P=/B; cd "$P" && git commit -m x', "/B"],
      ["P=/B; cd ${P} && git commit -m x", "/B"],
      ['P="/B"; cd "${P}" && git commit -m x', "/B"],
      ["P=/B\ncd $P/sub/dir && git commit -m x", "/B/sub/dir"],
      ['P=/B && cd "$P/sub" && git commit -m x', "/B/sub"],
      ["export P=/B; cd $P && git commit -m x", "/B"],
      ["P='/B'; cd $P && git commit -m x", "/B"],
      ["P=/B; pushd $P && git commit -m x", null],
      ["P=sub; cd $P && git commit -m x", "/A/work/sub"],
    ]);
  });

  test("a literal assignment resolves the -C target of git, and only that word", () => {
    assert.deepEqual(read("P=/B; git -C $P commit -m x")[1].words, ["git", "-C", "/B", "commit", "-m", "x"]);
    assert.deepEqual(read("P=/B; git -C ${P}/sub commit -m x")[1].words.slice(0, 3), ["git", "-C", "/B/sub"]);
    assert.deepEqual(read("P=/B; git -C $Q commit -m $P")[1].words, ["git", "-C", null, "commit", "-m", null]);
    assert.deepEqual(read("git -C $P commit")[0].words, ["git", "-C", null, "commit"]);
  });

  test("a later literal assignment replaces the value", () => {
    assertDirs([["P=/B; P=/C; cd $P && git commit -m x", "/C"]]);
  });

  test("a prefix assignment sets the variable for its own command only", () => {
    assertDirs([
      ["P=/B cd $P && git commit -m x", null],
      ["P=/B true; cd $P && git commit -m x", null],
    ]);
  });

  test("an assignment in a body, a subshell, a pipeline or after || stays unknown", () => {
    assertDirs([
      ["if true; then P=/B; fi; cd $P && git commit -m x", null],
      ["while true; do P=/B; break; done; cd $P && git commit -m x", null],
      ["for i in 1; do P=/B; done; cd $P && git commit -m x", null],
      ["case x in x) P=/B;; esac; cd $P && git commit -m x", null],
      ["f() { P=/B; }; f; cd $P && git commit -m x", null],
      ["f() { P=/B; }; P=/C; f; cd $P && git commit -m x", null],
      ["(P=/B); cd $P && git commit -m x", null],
      ["P=/B | cat; cd $P && git commit -m x", null],
      ["true || P=/B; cd $P && git commit -m x", null],
      ["true && P=/B; cd $P && git commit -m x", null],
      ["P=/B & cd $P && git commit -m x", null],
      ["true | P=/B; cd $P && git commit -m x", null],
    ]);
  });

  test("a use inside a body does not resolve, since the body can run again", () => {
    assertDirs([
      ["P=/B; for i in 1 2; do cd $P && git commit -m x; P=/C; done", null],
      ["P=/B; (cd $P && git commit -m x)", null],
      ["P=/B; if true; then cd $P && git commit -m x; fi", null],
    ]);
  });

  test("a change of the value that is not literal makes the variable unknown", () => {
    assertDirs([
      ["P=/B; P=$(pwd); cd $P && git commit -m x", null],
      ["P=/B; P=`pwd`; cd $P && git commit -m x", null],
      ["P=/B; P=$Q/x; cd $P && git commit -m x", null],
      ["P=/B; P=/B/*; cd $P && git commit -m x", null],
      ["P=/B; P+=/x; cd $P && git commit -m x", null],
      ["P=/B; P=; cd $P && git commit -m x", null],
      ["P=/B; export P=$(pwd); cd $P && git commit -m x", null],
      ["P=$(pwd); cd $P && git commit -m x", null],
    ]);
  });

  test("unset, read and the other builtins that set a variable make it unknown", () => {
    assertDirs([
      ["P=/B; unset P; cd $P && git commit -m x", null],
      ["P=/B; read P; cd $P && git commit -m x", null],
      ["P=/B; read -r P <x; cd $P && git commit -m x", null],
      ["P=/B; printf -v P x; cd $P && git commit -m x", null],
      ["P=/B; declare P=/C; cd $P && git commit -m x", null],
      ["P=/B; eval 'P=/C'; cd $P && git commit -m x", null],
      ["P=/B; source ./env.sh; cd $P && git commit -m x", null],
      ["P=/B; : ${P:=/C}; cd $P && git commit -m x", null],
      ["P=/B; ((P=3)); cd $P && git commit -m x", null],
      ["P=/B; echo $((P=3)); cd $P && git commit -m x", null],
      ["P=/B; for P in /C; do :; done; cd $P && git commit -m x", null],
    ]);
  });

  test("a parameter expansion with an operator and a variable that is not assigned stay unknown", () => {
    assertDirs([
      ["P=/B; cd ${P:-/C} && git commit -m x", null],
      ["P=/B/; cd ${P%/} && git commit -m x", null],
      ["P=/B; cd ${P/B/C} && git commit -m x", null],
      ["cd $P && git commit -m x", null],
      ['cd "$P/sub" && git commit -m x', null],
      ["P=/B; cd $Q && git commit -m x", null],
      ["P=/B; cd $1 && git commit -m x", null],
    ]);
  });

  test("an unquoted value with a blank or a glob is not one word, so it stays unknown", () => {
    assertDirs([
      ["P='/B C'; cd $P && git commit -m x", null],
      ['P="/B C"; cd "$P" && git commit -m x', "/B C"],
      ["P='/B*'; cd $P && git commit -m x", null],
    ]);
  });

  test("an assignment in a substitution does not reach the outer command", () => {
    assertDirs([["echo $(P=/B); cd $P && git commit -m x", null]]);
  });

  test("a variable resolves only when the cd reaches it: a step in a pipe or after || keeps its rules", () => {
    assertDirs([
      ["P=/B; cd $P | cat; git commit -m x", CWD],
      ["P=/B; false || cd $P; git commit -m x", null],
    ]);
  });
});

// T-20261202-3f1e: generated commands, with fast-check. A failure prints the seed and the smallest command that fails;
// give the seed to fc.assert ({ seed, path }) to run that case again.
const PIECES = [
  "!", "{", "}", "(", ")", "((", "))", "$(", "`", "${a}", "$a", '"', "'", "\\", "#", "<<A", "<<-A", "A", "\n",
  ";", ";;", "&", "&&", "||", "|", "|&", "if", "then", "elif", "else", "fi", "while", "until", "for", "in", "do",
  "done", "case", "esac", "time", "a)", "a=b", "cd", "a", "..", "/b", "-C", "git", "commit", "mkdir", "-p", "f()",
];
/** The words that a step can start with; a step of only these words has no command (T-20261202-c4a8). */
const STEP_KEYWORDS = ["!", "{", "}", "if", "then", "elif", "else", "fi", "while", "until", "do", "done", "time"];
const keywordSteps = fc.array(fc.constantFrom(...STEP_KEYWORDS), { minLength: 1, maxLength: 3 }).map((list) => list.join(" "));
const pieces = (maxLength) => fc.array(fc.constantFrom(...PIECES), { minLength: 1, maxLength }).map((list) => list.join(" "));
const SHELL_CHARS = [..."!{}()$`'\"\\#<>;&| \n\tacdfi=-./*?[]~"];
const commands = fc.oneof(pieces(40), fc.string({ unit: fc.constantFrom(...SHELL_CHARS), maxLength: 120 }), fc.string({ maxLength: 60 }));

describe("fuzz: generated commands (fast-check)", () => {
  test("the reader never throws", () => {
    fc.assert(
      fc.property(commands, (command) => {
        stepsOf(command, CWD);
        stepsOf(command, CWD, () => false);
        withoutHeredocs(command);
      }),
      { numRuns: 3000 },
    );
  });

  // The ratio of the growth test above: a linear reader takes about 5 times as long for 5 times the text.
  const FUZZ_LONG = LONG;
  const FUZZ_SHORT = SHORT;
  const repeated = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
  const ratioOf = (unit) => {
    const run = (command) => () => stepsOf(command, CWD, () => false);
    const once = () => fastest(run(repeated(unit, FUZZ_LONG))) / Math.max(fastest(run(repeated(unit, FUZZ_SHORT))), FLOOR_MS);
    let ratio = once();
    for (let tries = 1; tries < TRIES && ratio >= MAX_RATIO; tries++) ratio = Math.min(ratio, once());
    return ratio;
  };
  test(`a generated text repeated to ${FUZZ_LONG} characters takes at most ${MAX_RATIO} times as long as to ${FUZZ_SHORT}`, () => {
    fc.assert(
      fc.property(fc.oneof(pieces(4), keywordSteps), (unit) => {
        const ratio = ratioOf(`${unit} `);
        assert.ok(ratio < MAX_RATIO, `${JSON.stringify(unit)}: ${ratio.toFixed(1)} times`);
      }),
      { numRuns: 40 },
    );
  });

  const FOLDERS = ["a", "b", "a/b", "..", "nope", "/nope", "new", "new/x", ".", "b/"];
  const scripts = fc.letrec((tie) => ({
    atom: fc.oneof(
      { weight: 6, arbitrary: fc.constantFrom(...FOLDERS).map((f) => `cd ${f}`) },
      { weight: 1, arbitrary: fc.constantFrom(...FOLDERS).map((f) => `! cd ${f}`) },
      { weight: 1, arbitrary: fc.constantFrom("new", "-p new/x", "a").map((f) => `mkdir ${f} 2>/dev/null`) },
      { weight: 1, arbitrary: fc.constantFrom(...FOLDERS).map((f) => `cd ${f} | true`) },
      { weight: 1, arbitrary: fc.constantFrom(...FOLDERS).map((f) => `for i in 1 2; do cd ${f}; p; done`) },
      { weight: 1, arbitrary: fc.constantFrom(...FOLDERS).map((f) => `x=$(cd ${f} && pwd)`) },
      { weight: 2, arbitrary: fc.constantFrom("true", "false") },
      { weight: 4, arbitrary: fc.constant("p") },
    ),
    group: fc.oneof(
      tie("script").map((s) => `( ${s} )`),
      tie("script").map((s) => `{ ${s}; }`),
      fc.tuple(tie("script"), tie("script")).map(([a, b]) => `if ${a}; then ${b}; fi`),
      fc.tuple(tie("script"), tie("script"), tie("script")).map(([a, b, c]) => `if ${a}; then ${b}; else ${c}; fi`),
      tie("script").map((s) => `! { ${s}; }`),
    ),
    part: fc.oneof({ depthSize: "small", withCrossShrink: true }, tie("atom"), tie("group")),
    script: fc
      .tuple(tie("part"), fc.array(fc.tuple(fc.constantFrom(" && ", " || ", "; ", "\n", " | "), tie("part")), { maxLength: 4 }))
      .map(([first, rest]) => first + rest.map(([op, part]) => op + part).join("")),
  })).script;
  const numbered = (script) => {
    let id = 0;
    return script.replace(/\bp\b(?!\w)/g, () => `p ${id++}`);
  };

  test("each folder that the reader knows is the PWD of bash", { skip: hasBash ? false : "bash is not installed" }, () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "shell-fuzz-")));
    let n = 0;
    try {
      fc.assert(
        fc.property(scripts, (script) => {
          const name = String(n++);
          const root = sandbox(base, name);
          for (const name of ["a/b", "b", "a/a"]) mkdirSync(join(root, name), { recursive: true });
          try {
            assert.deepEqual(compareWithBash(numbered(script), root).wrong, []);
          } finally {
            rmSync(join(base, name), { recursive: true, force: true });
          }
        }),
        { numRuns: 300 },
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
