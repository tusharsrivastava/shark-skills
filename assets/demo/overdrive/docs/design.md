# Ledger: how money moves

The ledger keeps every amount as **integer cents**. A split, a discount or a refund never loses or makes up a cent.
This page shows the flow of one order, the rules that keep the totals exact, and the plan for the next release.

## The flow of an order

```mermaid
flowchart TD
  O[Order placed] --> D{Discount code?}
  D -- yes --> A[applyDiscount: half up to a cent]
  D -- no --> T[Total in cents]
  A --> T
  T --> S[splitEvenly over the payers]
  S --> C{Shares add up to the total?}
  C -- yes --> L[Write the ledger lines]
  C -- no --> R[Reject: a cent is lost]
  R -.-> S
```

## The money rules

| Rule | Example | Why |
| --- | --- | --- |
| Amounts are integer cents | `toCents("12.30")` is `1230` | A float cannot hold `0.1` exactly. |
| A split keeps every cent | `splitEvenly(101, 4)` is `[26, 25, 25, 25]` | The first shares take the leftover cents. |
| A discount rounds half up | `applyDiscount(999, 10)` is `899` | The shop's receipts round this way today. |
| Display happens once, at the edge | `formatMoney(1230)` is `€12.30` | Code never parses display text back into money. |

## Where each rule is checked

```shark-zones
| rule | unit tests | code review | ledger audit |
| --- | --- | --- | --- |
| integer cents | holds | holds | holds |
| split keeps every cent | broken C1 | running | ? |
| half-up discount | holds | holds | running |
```

## Two payers, one total

When two payers split the same order at the same time, both read the balance before either writes it. The second
write must see the first, or a share is lost.

```mermaid
gantt
  title Two payers, one order
  dateFormat X
  axisFormat %Lms
  section Payer A
  read total   :a1, 0, 3
  write share  :crit, a2, after b1, 2
  section Payer B
  read total   :b1, 1, 4
  write share  :b2, after b1, 2
```

## The next release

1. Make the split exact (`splitEvenly` drops the leftover cents today).
2. Add currency codes to `formatMoney`.
3. Decide the rounding mode for discounts (see the open questions in the side pane).

```js
// The fix for step 1: the first shares take the leftover cents.
const extra = cents - share * parts;
return Array.from({ length: parts }, (_, i) => share + (i < extra ? 1 : 0));
```
