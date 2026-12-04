// A stand-in for `depcruise --output-type json` in the unit tests: prints the captured real output (depcruise.json).
// FAKE_DEPCRUISE_OLD_NODE=1 prints dependency-cruiser's refusal on an unsupported Node version instead.
import { readFileSync } from "node:fs";
if (process.env.FAKE_DEPCRUISE_OLD_NODE) {
  process.stderr.write("ERROR: Your node version (25.8.1) is not supported. dependency-cruiser\n       follows the node.js release cycle and runs on these node versions:\n       ^22||^24||>=26\n");
  process.exit(1);
}
process.stdout.write(readFileSync(new URL("./depcruise.json", import.meta.url), "utf8"));
