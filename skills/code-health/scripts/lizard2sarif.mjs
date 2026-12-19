#!/usr/bin/env node
/**
 * Converts Lizard output to SARIF for shark:code-health.
 *
 * Usage:
 *   lizard2sarif.mjs [--ccn 10] [--ccn-block 20] [--nloc 60] [--params 5] [<lizard output file>]   (stdin without a file)
 *
 * Reads the CSV (`lizard --csv`), XML (`lizard --xml`), warning (`lizard -w`) or default table output. Writes one
 * SARIF log with one result per function over a budget (rules cx-ccn, cx-nloc, cx-params). The run also carries
 * every function's metrics in `properties.sharkFunctions`, which `health.mjs` uses for the delta check.
 *
 * Exit codes: 0 converted; 2 usage error or input that is not Lizard output.
 */
import { readFileSync } from "node:fs";
import { COMPLEXITY_DEFAULTS, isBlocking, overLimits } from "./limits.mjs";
import { isMain } from "./main.mjs";


/** The rows of a CSV text. A quoted cell can hold a comma, a doubled quote and a line break. Blank lines are skipped. */
function csvRows(text) {
  const rows = [];
  let cells = [];
  let cur = "";
  let q = false;
  const endRow = () => {
    cells.push(cur);
    if (cells.length > 1 || cur.trim()) rows.push(cells);
    cells = [];
    cur = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      cells.push(cur);
      cur = "";
    } else if (c === "\n") endRow();
    else if (c !== "\r") cur += c;
  }
  endRow();
  return rows;
}

const clean = (p) => String(p).replace(/^\.\//, "");

/** The NLOC of a Lizard cell; 0 when Lizard writes a negative count. */
const nlocOf = (cell) => Math.max(0, Number(cell));
const paramsOf = (sig) => {
  const m = String(sig).match(/\(([\s\S]*)\)/);
  if (!m || !m[1].trim()) return 0;
  return m[1].split(",").filter((s) => s.trim()).length;
};
const xmlUnescape = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** The XML format (`--xml`): no end line and no parameter count. */
function parseXml(t) {
  const fnBlock = t.match(/<measure type="Function">([\s\S]*?)<\/measure>/);
  if (!fnBlock) return [];
  const labels = [...fnBlock[1].matchAll(/<label>([^<]*)<\/label>/g)].map((m) => m[1].toLowerCase());
  const out = [];
  for (const m of fnBlock[1].matchAll(/<item name="([^"]*)">([\s\S]*?)<\/item>/g)) {
    const at = xmlUnescape(m[1]).match(/^(.*) at (.*):(\d+)$/);
    if (!at) continue;
    const values = [...m[2].matchAll(/<value>([^<]*)<\/value>/g)].map((v) => Number(v[1]));
    out.push({
      file: clean(at[2]),
      name: at[1].replace(/\s*\((?:\.\.\.|[^()]*)\)\s*$/, "").trim() || at[1],
      start: Number(at[3]),
      end: Number(at[3]),
      ccn: values[labels.indexOf("ccn")] ?? 0,
      nloc: values[labels.indexOf("ncss")] ?? 0,
      // the XML format writes each signature as "(...)": the parameter count is not in it
      params: /\(\.\.\.\)\s*$/.test(at[1]) ? 0 : paramsOf(at[1]),
    });
  }
  return out;
}

/** The warnings format (`-w`). */
const parseWarnings = (t) =>
  [...t.matchAll(/^(.+?):(\d+): warning: (.+?) has (\d+) NLOC, (\d+) CCN, \d+ token, (\d+) PARAM, (\d+) length/gm)].map((m) => ({
    file: clean(m[1]),
    name: m[3].replace(/@.*$/, ""),
    start: Number(m[2]),
    end: Number(m[2]) + Number(m[7]) - 1,
    ccn: Number(m[5]),
    nloc: Number(m[4]),
    params: Number(m[6]),
  }));

/** The default table format. */
const parseTable = (t) =>
  [...t.matchAll(/^\s*(-?\d+)\s+(\d+)\s+\d+\s+(\d+)\s+\d+\s+(.+)@(\d+)-(\d+)@(.+?)\s*$/gm)].map((m) => ({
    file: clean(m[7]),
    name: m[4].trim(),
    start: Number(m[5]),
    end: Number(m[6]),
    ccn: Number(m[2]),
    nloc: nlocOf(m[1]),
    params: Number(m[3]),
  }));

/** The CSV format (`--csv`); null when a row is not one. */
function parseCsv(t) {
  const rows = csvRows(t);
  if (!rows.length) return /no function|^\s*$/i.test(t) ? [] : null;
  const body = /^nloc$/i.test(rows[0][0]?.trim()) ? rows.slice(1) : rows;
  if (body.some((r) => r.length < 11 || !/^-?\d+$/.test(r[0].trim()))) return null;
  return body.map((r) => ({
    file: clean(r[6]),
    name: r[7],
    start: Number(r[9]),
    end: Number(r[10]),
    ccn: Number(r[1]),
    nloc: nlocOf(r[0]),
    params: Number(r[3]),
  }));
}

/**
 * Parses Lizard output.
 *
 * @returns {{ file: string, name: string, start: number, end: number, ccn: number, nloc: number, params: number }[] | null}
 *   The functions, or null when the text is not Lizard output.
 */
export function parseLizard(text) {
  // `-Eduplicate` prints its blocks after the functions: they are not functions.
  const t = String(text ?? "").split(/^Duplicates\s*$/m)[0];
  if (/<cppncss/.test(t)) return parseXml(t);
  return [parseWarnings(t), parseTable(t)].find((found) => found.length) ?? parseCsv(t);
}

/** Whether `text` looks like any Lizard output format. */
export function isLizard(text) {
  const t = String(text ?? "");
  if (/<cppncss/.test(t) || / warning: .+ has \d+ NLOC, \d+ CCN/.test(t)) return true;
  if (/NLOC\s+CCN\s+token\s+PARAM/.test(t)) return true;
  const firstLine = t.split(/\r?\n/).find((l) => l.trim()) ?? "";
  return /^NLOC,CCN,token,PARAM/i.test(firstLine) || /^-?\d+,\d+,\d+,\d+,\d+,"?[^,]*@\d+-\d+@/.test(firstLine);
}

/** The over-budget results for one function, as absolute checks (no baseline). */
export function overBudget(fn, budgets = COMPLEXITY_DEFAULTS) {
  return overLimits(fn, budgets).map(({ rule, field, value, budget }) => ({
    ruleId: rule,
    level: rule === "cx-ccn" && isBlocking(fn, budgets) ? "error" : "warning",
    text: field === "params" ? `\`${fn.name}\` has ${value} parameters (budget ${budget}).` : `\`${fn.name}\` ${field} ${value} (budget ${budget}).`,
  }));
}

/** Lizard functions to one SARIF log. */
export function lizardToSarif(functions, budgets = COMPLEXITY_DEFAULTS) {
  const results = [];
  for (const fn of functions) {
    for (const r of overBudget(fn, budgets)) {
      results.push({
        ruleId: r.ruleId,
        level: r.level,
        message: { text: r.text },
        locations: [{ physicalLocation: { artifactLocation: { uri: fn.file }, region: { startLine: fn.start || 1 } } }],
      });
    }
  }
  return {
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "lizard",
            rules: [
              { id: "cx-ccn", shortDescription: { text: "Cyclomatic complexity over budget" } },
              { id: "cx-nloc", shortDescription: { text: "Function length over budget" } },
              { id: "cx-params", shortDescription: { text: "Too many parameters" } },
            ],
          },
        },
        results,
        properties: { sharkFunctions: functions },
      },
    ],
  };
}

function main(argv) {
  const budgets = { ...COMPLEXITY_DEFAULTS };
  const flags = { "--ccn": "ccn.warn", "--ccn-block": "ccn.block", "--nloc": "nloc.warn", "--params": "params.warn" };
  let file = null;
  for (let i = 0; i < argv.length; i++) {
    if (flags[argv[i]]) {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v)) return usage();
      budgets[flags[argv[i - 1]]] = v;
    } else if (argv[i].startsWith("-")) return usage();
    else file = argv[i];
  }
  let text;
  try {
    text = readFileSync(file ?? 0, "utf8");
  } catch (e) {
    process.stderr.write(`lizard2sarif: cannot read input: ${e.message}\n`);
    return 2;
  }
  const fns = parseLizard(text);
  if (!fns) {
    process.stderr.write("lizard2sarif: the input is not Lizard CSV, XML, warning or table output.\n");
    return 2;
  }
  process.stdout.write(JSON.stringify(lizardToSarif(fns, budgets), null, 1) + "\n");
  return 0;
}

function usage() {
  process.stderr.write("usage: lizard2sarif.mjs [--ccn N] [--ccn-block N] [--nloc N] [--params N] [file]\n");
  return 2;
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
