/**
 * Shell pieces that the analyzer runs (health.mjs) and the gate runner (gate-runner.mjs) share: quoting, and the
 * process group that ends with this process.
 */

/** Quotes a value for a POSIX shell, so that it stays one word. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export const HAS_GROUPS = process.platform !== "win32";

/** The shell text that ends the process group of the shell when this process is gone (killed, or stopped by the user). */
export const WATCHER = `( while kill -0 ${process.pid}; do sleep 1; done; kill -KILL -$$ ) > /dev/null 2>&1 &`;
