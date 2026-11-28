// A stand-in for `lint-imports` in the unit tests: prints the captured real report of import-linter 2.17
// (import-linter-broken.txt) and exits 1, as lint-imports does on a broken contract. FAKE_LINT_IMPORTS_KEPT=1
// prints the report with every contract kept (import-linter-kept.txt) and exits 0.
import { readFileSync } from "node:fs";
const kept = Boolean(process.env.FAKE_LINT_IMPORTS_KEPT);
process.stdout.write(readFileSync(new URL(kept ? "./import-linter-kept.txt" : "./import-linter-broken.txt", import.meta.url), "utf8"));
process.exit(kept ? 0 : 1);
