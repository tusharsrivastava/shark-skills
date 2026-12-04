/**
 * The known-issues scan: the comments of the source files that name an issue (owner decision D-20261130-fe1a).
 * FIXME, HACK, XXX and BUG count; TODO is listed and not scored. Pure text: no analyzer and no network, so the check
 * runs in every git repository.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A comment leader at the line start or after white space (so not inside a string that starts with it), then the word
// in capitals, then `:`, `(`, white space or the line end.
const MARKER = /(?:^|\s)(?:\/\/+|#+|\/\*+|\*|--|<!--)\s*(FIXME|HACK|XXX|BUG|TODO)(?=[:(\s]|$)/;

/** The issue words of a text, one for each line that has one. */
export const markersIn = (text) => text.split("\n").map((line) => MARKER.exec(line)?.[1]).filter(Boolean);

/**
 * Counts the markers of the files.
 *
 * @param {string} root The repository.
 * @param {string[]} files Paths relative to the root; a file that is gone from the working tree is left out.
 * @returns {{ marked: number, todo: number, files: number }} The scored markers, the TODO comments, the files read.
 */
export function scanMarkers(root, files) {
  const out = { marked: 0, todo: 0, files: 0 };
  for (const file of files) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const words = markersIn(readFileSync(path, "utf8"));
    const todo = words.filter((w) => w === "TODO").length;
    out.files += 1;
    out.todo += todo;
    out.marked += words.length - todo;
  }
  return out;
}
