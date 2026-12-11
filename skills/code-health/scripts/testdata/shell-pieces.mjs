/** Generators of shell text pieces for the reader tests: shell.test.mjs and timing/shell-linear.test.mjs share them. */
import fc from "fast-check";

export const PIECES = [
  "!", "{", "}", "(", ")", "((", "))", "$(", "`", "${a}", "$a", '"', "'", "\\", "#", "<<A", "<<-A", "A", "\n",
  ";", ";;", "&", "&&", "||", "|", "|&", "if", "then", "elif", "else", "fi", "while", "until", "for", "in", "do",
  "done", "case", "esac", "time", "a)", "a=b", "cd", "a", "..", "/b", "-C", "git", "commit", "mkdir", "-p", "f()",
];
/** The words that a step can start with; a step of only these words has no command (T-20261202-c4a8). */
export const STEP_KEYWORDS = ["!", "{", "}", "if", "then", "elif", "else", "fi", "while", "until", "do", "done", "time"];
export const keywordSteps = fc.array(fc.constantFrom(...STEP_KEYWORDS), { minLength: 1, maxLength: 3 }).map((list) => list.join(" "));
export const pieces = (maxLength) => fc.array(fc.constantFrom(...PIECES), { minLength: 1, maxLength }).map((list) => list.join(" "));
