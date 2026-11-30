/** Shell text: what is a command and what is only text. The secrets guard, the test records and the commit gate use it. */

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
