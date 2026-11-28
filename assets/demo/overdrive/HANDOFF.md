# Handoff

## Next

- Make the split tests pass: `splitEvenly` loses the leftover cents.
- Then add currency codes to `formatMoney`.

## Waiting on the user

- Currency: keep one currency per ledger, or allow mixed currencies with a conversion table?
- Rounding: banker's rounding (half-even) for discounts, or keep half-up as the shop does today?

## Queue

- `toCents` accepts "1.234" and drops the third digit without a warning.
