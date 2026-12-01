/** The main guard of every kit script: is this module the script that node started? */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * True when the module at `url` (an `import.meta.url`) is the script of this process (`process.argv[1]`).
 * Both sides are resolved through links, so a symbolic link, a relative path or a folder with a space still counts.
 * False, never a throw, when `argv[1]` is missing or cannot be resolved (for example `node -e` or a deleted file).
 */
export function isMain(url) {
  try {
    const script = process.argv[1];
    if (!script) return false;
    return realpathSync(script) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}
