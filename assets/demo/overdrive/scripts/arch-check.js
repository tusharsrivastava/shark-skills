// The architecture rule of the ledger demo: code in src/ never imports test/. Prints SARIF, as the `arch:check` row needs.
import { readdirSync, readFileSync } from "node:fs";

const RULE = "arch-src-imports-test";
const results = [];
for (const name of readdirSync("src").filter((file) => file.endsWith(".js"))) {
  readFileSync(`src/${name}`, "utf8")
    .split("\n")
    .forEach((line, index) => {
      if (!/from\s+["'][./]*\/test\//.test(line)) return;
      results.push({
        ruleId: RULE,
        level: "error",
        message: { text: `src/${name} imports test/ (${RULE}).` },
        locations: [{ physicalLocation: { artifactLocation: { uri: `src/${name}` }, region: { startLine: index + 1 } } }],
      });
    });
}
console.log(JSON.stringify({ version: "2.1.0", runs: [{ tool: { driver: { name: "arch-check" } }, results }] }));
