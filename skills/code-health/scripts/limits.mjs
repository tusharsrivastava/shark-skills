/** The complexity limits: which metric, which budget key, and what is over. The review, the SARIF and the grade use it. */

export const COMPLEXITY_DEFAULTS = {
  "ccn.warn": 10,
  "ccn.block": 20,
  "ccn.no_increase_over": 10,
  "nloc.warn": 60,
  "params.warn": 5,
};

/** One entry for each metric: its rule, its field in a Lizard function, its budget key. */
const METRICS = [
  { rule: "cx-ccn", field: "ccn", key: "ccn.warn" },
  { rule: "cx-nloc", field: "nloc", key: "nloc.warn" },
  { rule: "cx-params", field: "params", key: "params.warn" },
];

const limit = (budgets, key) => Number(budgets[key] ?? COMPLEXITY_DEFAULTS[key]);

/** Every metric of a function with its limit: { rule, field, value, budget, over }. */
export const metricsOf = (fn, budgets) =>
  METRICS.map(({ rule, field, key }) => ({ rule, field, value: fn[field], budget: limit(budgets, key), over: fn[field] > limit(budgets, key) }));

/** The metrics of a function that are over their limit. */
export const overLimits = (fn, budgets) => metricsOf(fn, budgets).filter((m) => m.over);

/** Whether the complexity of a function is over the limit that blocks a merge. */
export const isBlocking = (fn, budgets) => fn.ccn > limit(budgets, "ccn.block");

/** Whether a complexity that rose is reported: it is above `ccn.no_increase_over`. */
export const isWorse = (fn, old, budgets) => fn.ccn > old.ccn && fn.ccn > limit(budgets, "ccn.no_increase_over");
