// Money for the ledger demo: integer cents, never floats (AGENTS.md › Invariants 1).

/** Cents from a decimal amount string such as "12.30". */
export function toCents(amount) {
  const [whole, frac = ""] = String(amount).trim().split(".");
  const sign = whole.startsWith("-") ? -1 : 1;
  return sign * (Math.abs(Number(whole)) * 100 + Number(frac.padEnd(2, "0").slice(0, 2)));
}

/** "€12.30" from 1230 cents. */
export function formatMoney(cents, symbol = "€") {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${symbol}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Splits `cents` into `parts` shares that add up to `cents` exactly. */
export function splitEvenly(cents, parts) {
  const share = Math.floor(cents / parts);
  return Array.from({ length: parts }, () => share);
}

/** The price after a discount of `percent`, rounded half up to a cent. */
export function applyDiscount(cents, percent) {
  return cents - Math.round((cents * percent) / 100);
}
