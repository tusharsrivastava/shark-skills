/**
 * Parses the NUL-separated output of git (`-z`), so that a path with a non-ASCII character or a space is the real
 * path and never the quoted text that git prints without `-z`.
 */

/**
 * Splits a NUL-separated list of paths.
 *
 * @param {string} out The output of a git command run with `-z`.
 * @returns {string[]} The paths.
 */
export function pathsZ(out) {
  return out.split("\0").filter(Boolean);
}

/**
 * Parses `git diff --name-status -z --no-renames`.
 *
 * @param {string} out The output of the command.
 * @returns {{ status: string, path: string }[]} One entry for each changed path, with the first letter of its status.
 */
export function nameStatusZ(out) {
  const parts = pathsZ(out);
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i][0], path: parts[i + 1] });
  return changes;
}
