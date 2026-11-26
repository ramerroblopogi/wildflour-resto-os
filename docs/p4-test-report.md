# P1–P4 Test Report

**Date:** 26 November 2026
**Environment:** Windows 11 · Laragon MySQL 8.4.3 · Node.js 24.20.0 · Jest 29 · Supertest 6
**Database:** disposable `wildflour_restaurant_test` only (rebuilt from
`database/schema/baseline.sql` + migrations 001–005 + seed before every run)
**Command:**

```bash
npm test
# = npm run db:test:setup
#   && node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand
```

## Result

```
Test Suites: 17 passed, 17 total
Tests:       150 passed, 150 total
Snapshots:   0 total
Time:        78.399 s
Exit code:   0
```

No test was skipped, removed or weakened to obtain this result. One P3 assertion
that hardcoded the migration ledger length was updated from four to five entries
because migration 005 legitimately adds `005-pos.js`.

## Suites

| Suite | Tests | Area |
|---|---|---|
| `p1-auth.test.js` | 13 | Login, lockout, session rotation, inactive account, logout |
| `p1-infrastructure.test.js` | 4 | Schema objects, runner idempotency, seeder, role matrix |
| `p1-rbac.test.js` | 10 | Module/action enforcement and 403 behaviour |
| `p2-reservations-workflows.test.js` | 25 | Guest/table booking, transitions, public token, cancellation |
| `p2-concurrency.test.js` | 3 | Row-locked double-booking prevention (10 iterations) |
| `p3-hr-employees.test.js` | 11 | Employee CRUD, deactivation, status history, scoping |
| `p3-hr-attendance.test.js` | 11 | Clock-in/out, lateness, undertime, one row per day |
| `p3-hr-shifts.test.js` | 8 | Scheduling, overlap rejection under locks |
| `p3-hr-leave.test.js` | 9 | Leave types, approval, self-review block, cancellation |
| `p3-hr-dashboard.test.js` | 6 | Live dashboard figures, absent derivation, audit |
| `p3-hr-rbac.test.js` | 9 | Six-role HR access matrix |
| `p3-hr-migration.test.js` | 8 | P3 schema, idempotency, ledger |
| `p4-pos-pricing.test.js` | 10 | VAT-inclusive math, Senior/PWD, rounding, change, split balances |
| `p4-pos-shifts.test.js` | 11 | Shift open/close, one-open guard, expected cash, variance, audit |
| `p4-pos-orders.test.js` | 17 | Orders, payments, split, idempotency, discounts, void, refund, receipts, reservations, HTTP |
| `p4-pos-rbac.test.js` | 9 | Six-role POS access, separation of duties, CSRF, navigation |
| `p4-pos-migration.test.js` | 10 | 005 schema, unique guards, re-runnability, permissions unchanged |

## P4 behaviours explicitly verified

- **Tax:** ₱1,120 VAT-inclusive → VAT ₱120, total ₱1,120 (VAT extracted, never added).
- **Senior/PWD:** ₱1,120 → net ₱1,000 → 20% discount ₱200 → payable ₱800, VAT ₱0.
- **Approval:** a pending discount blocks payment until a manager/administrator
  approves; cashier approval attempts return 403.
- **Split payments:** cash + GCash settle one order; the order is only paid when
  the balance reaches zero.
- **Idempotency:** the same `request_key` creates exactly one payment; the
  database also enforces it with a UNIQUE index.
- **Overpayment / under-tender / missing e-wallet reference:** all refused.
- **Void:** unpaid only, reason required; paid orders must be refunded.
- **Refund:** payments become `refunded`, order becomes `refunded`, receipt
  snapshot is unchanged, second refund refused.
- **Receipts:** one per order (`order_id` UNIQUE), `RCPT-YYYYMMDD-NNNN`,
  re-issuing returns the original.
- **Shifts:** active linked employee required; one open shift per terminal
  (service + database); expected cash = float + cash sales − cash refunds;
  variance stored on close; second close refused.
- **Reservations:** only `seated` can create an order; one active order per
  reservation; voiding frees the slot without changing the P2 reservation.
- **RBAC:** administrator/manager full; cashier view/create/update; host
  view/create; inventory staff view only; HR staff none.
- **CSRF:** an unsafe request without a token is 403 and writes nothing.
- **Audit:** order creation, discount request/decision, payments, voids, refunds,
  shift open/close write audit rows; ID/reference values are masked in metadata.

## Known test limitations

- Tests run against MySQL; SQLite is not supported.
- The browser pass is separate (`browser-verification.md`) because Jest does not
  drive a browser.
- No load/performance test was run; P4 scopes single-terminal use.
- Email delivery, payment gateways and BIR/ATP receipt validation are out of
  scope and therefore untested.
