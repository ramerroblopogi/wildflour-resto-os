# 05 — Live Schema Reconciliation (P1)

**Date:** 25 November 2026
**Trigger:** During P1 environment checks, the live MySQL database was found to be **already populated**, contradicting the Phase 1 inference that only a `Users` table existed. Phase 1 could not inspect the DB (no `node_modules`, no `mysql` CLI), so this document corrects the record and explains how implementation was adapted.

---

## 1. What was actually found

**Database:** `wildflour_restaurant` on Laragon MySQL **8.4.3**
**Backup taken before any change:**
`database/backups/wildflour_restaurant_20261125_021357.sql` (60 KB, full data + schema)
`database/backups/schema_before.sql` (schema-only snapshot, 28 tables)
**Baseline used for test databases:** `database/schema/baseline.sql`

| Group | Existing tables | Rows observed |
|---|---|---|
| Auth/RBAC | `roles`, `role_permissions`, `users` | 6 roles, 42 permission rows, 6 users |
| HR | `departments`, `positions`, `employees`, `attendance`, `shifts`, `leave_requests`, `pos_shifts` | 4 depts, 13 positions, 8 employees |
| Reservations | `restaurant_tables`, `reservations` | 12 tables, 0 reservations |
| Menu | `menu_categories`, `menu_items` | 8 categories, 27 items (all `is_sample_data = 1`) |
| POS | `pos_orders`, `pos_order_items`, `payments` | 0 |
| Inventory | `suppliers`, `inventory_items`, `recipes`, `inventory_counts`, `inventory_count_items`, `stock_movements`, `purchase_orders`, `purchase_order_items` | 6 suppliers, 18 items (all sample), 51 recipe rows |
| Audit/settings | `audit_logs`, `settings` | 1 audit row, 18 settings |

Seeded accounts: `admin@wildflour.local` (Administrator), plus demo Manager, Host, Cashier, Inventory Staff and HR Staff accounts. Sample data is correctly flagged in `menu_items` and `inventory_items`.

**Conclusion:** this database belongs to the same project (settings say "Wildflour Café + Bakery", demo accounts use `wildflour.local`), but its schema was created outside the current source tree. It must be **evolved, never regenerated**.

---

## 2. Key differences from the Phase 1 design

| Area | Phase 1 design (doc 02) | Live schema | P1 response |
|---|---|---|---|
| Naming | PascalCase tables, camelCase columns | snake_case tables and columns | Models map explicit `tableName` + `field`; no renames |
| Permissions | `permissions` slug catalogue + `role_permissions(roleId, permissionId)` | `role_permissions(id, role_id, module, can_view, can_create, can_update, can_delete)` | RBAC implemented as **module + action** (`admin.view`), matching live data |
| Users | `roleId` NOT NULL, throttle columns in initial design | `role_id` nullable, no throttle columns | Migration 002 adds `failed_login_count`, `locked_until`, `password_changed_at` |
| Guests | separate `guests` table | guest name/email/phone embedded in `reservations` | P2 decision pending (§5) |
| Tables | `tables` with zones/shape/capacity | `restaurant_tables` with `zone`, `status`, `capacity` | Use as-is |
| Tax | `tax_rates` table | global `settings.tax_rate = 12`; `pos_orders.tax_rate/tax_amount` | P4 pricing service; VAT-exempt item support needs a migration |
| Modifiers | `modifier_groups/options` | none | P4 migration if required by scope |
| Discounts | `discounts` table | `pos_orders.discount_type/rate/amount` | P4 decision (Senior/PWD rules still open) |
| Refunds/receipts | dedicated tables | `pos_orders.status`/`payments.status` only | P4 migration for receipts, approval trail |
| Stock ledger | `stock_movements` with unique idempotency key | `stock_movements(type, reference_type, reference_id, ...)`, **no unique key** | P5 migration adds the idempotency index |
| Cashier shifts | one open per user/terminal, drawer reconciliation | `pos_shifts(employee_id, status, opening_float, closing_cash)` | P3/P4 adapt; uniqueness enforced in service + migration |
| Sessions | persistent store | none | Migration 002 creates `sessions` |
| Migrations | versioned runner | none (`sync({force})` only) | `schema_migrations` ledger + runner shipped in P1 |

---

## 3. P1 changes applied to the live database (all additive)

Backup exists. Operation explained before execution.

1. Created `schema_migrations` (ledger).
2. `001-baseline.js` — verified required tables; changed nothing.
3. `002-auth-hardening.js`:
   - `users.failed_login_count INT UNSIGNED NOT NULL DEFAULT 0`
   - `users.locked_until DATETIME NULL`
   - `users.password_changed_at DATETIME NULL`
   - created `sessions(sid, expires, data)`
4. Seeder (idempotent): 0 new roles, 0 new permissions (matrix already present), Administrator password reset from `.env` so authenticated verification was possible.

No table, column or row was deleted. `sync({ force: true })` was removed from the code path (root `migrate.js` now delegates to the safe runner and warns).

---

## 4. Verification evidence

- `npm run db:status` → 2 applied migrations, 0 pending.
- Test database `wildflour_restaurant_test` rebuilt from `database/schema/baseline.sql` + migrations + seed.
- 16 Jest/Supertest tests pass (schema, seeder idempotency, CSRF, login, rotation, lockout, inactive account, logout, RBAC 403, 404).
- Live HTTP smoke test: `/login` 200 → POST login 302 → `/dashboard` 200 → `/admin/system` 200 → POST logout 302 → `/dashboard` 302. Audit rows written; CSP header present.

---

## 5. Decisions still required (schema-affecting)

1. **Guest profiles (P2):** keep guest fields embedded in `reservations`, or migrate to a `guests` table with repeat-visit history? Embedded is less work; a `guests` table matches the brief's "guest profiles" and supports search/history better. Recommendation: add `guests` + `reservations.guest_id` in P2, backfilling from existing columns.
2. **Reservation tables:** `reservations.table_id` is single-table. Party sizes above one table need a `reservation_tables` join table for combined tables. Recommendation: add it in P2.
3. **Tax-exempt items (P4):** ✅ **resolved in migration 005** — `menu_items.is_taxable` (default 1) and a per-line `pos_order_items.is_taxable` snapshot so VAT-inclusive pricing never double-charges and exempt items are configurable.
4. **Stock idempotency (P5):** unique index on `stock_movements(reference_type, reference_id, inventory_item_id, type)` — safe because the ledger is currently empty.
5. **Receipts/refunds (P4):** ✅ **resolved in migration 005** — `pos_receipts` stores one immutable JSON snapshot per order; `pos_refunds` stores the approval/processing trail. Payments remain *recorded*, never gateway-processed.

---

## 7. P4 reconciliation (26 November 2026)

Migration **005-pos.js** extends the existing POS tables rather than replacing them:

- `menu_items.is_taxable`, `pos_order_items.is_taxable`
- `pos_orders`: discount status/reference/holder, approver and void actor,
  `active_reservation_key` (unique active-order guard)
- `pos_shifts`: `terminal`, generated `open_terminal_key` (one open shift per
  terminal), `variance`, `closed_by`
- `payments`: `paid_at`, `shift_id`, `request_key` (idempotent submission)
- New: `pos_receipts`, `pos_refunds`, `pos_document_sequences`
- Settings: `pos_terminal_id`, `pos_receipt_footer`

No permission row was added: manager approvals, voids and refunds reuse the
live `pos.delete` flag, while cashier/host/inventory keep their existing scopes.

**Applied and verified:** test DB rebuild + migration rerun test, then the
development database (`db:status` → 5 applied, 0 pending). Pre-migration backup:
`backups/wildflour_restaurant-2026-11-26T13-02-30-025Z.sql` (SHA-256 recorded).
Existing 27 menu items, 6 users, 8 employees and audit rows were preserved; all
POS transactional tables were empty before P4 and remain history-driven after.

---

## 6. Documentation corrections

- Phase 1 doc 01 §4 said only `Users` could exist. That inference is superseded by this document.
- Phase 1 doc 02 remains the *target* architecture; where it differs from the live schema, this reconciliation governs implementation order and naming.
- The test suite always runs against its own disposable database and never the development database.
