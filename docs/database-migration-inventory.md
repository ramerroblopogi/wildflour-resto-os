# Database Migration Inventory — P1 to P4

**Database:** MySQL 8.0+ (developed on 8.4.3)
**Runner:** `database/runner.js` (ledger: `schema_migrations(name, batch, applied_at)`)
**Command:** `npm run migrate` · status: `npm run db:status` · rollback: `npm run db:rollback`

Migrations are applied in filename order, one batch per run. Every migration is
written to be re-runnable because MySQL DDL auto-commits. The runner records a
migration only after `up()` resolves, so a partially applied migration must be
safe to run again — which is exactly how 004 and 005 are written (check, then
alter).

---

## 1. Inventory and required order

| # | File | Batch on dev | Creates / changes | Destructive? |
|---|---|---|---|---|
| 001 | `001-baseline.js` | 1 | Verifies the pre-existing baseline objects; no data change | No |
| 002 | `002-auth-hardening.js` | 2 | `users.failed_login_count`, `users.locked_until`, `users.password_changed_at`; `sessions` table | No |
| 003 | `003-reservations.js` | 2 | `guests`, `reservation_tables`, `reservation_status_history`; reservation columns and indexes | No |
| 004 | `004-hr-management.js` | 3 | `leave_types`, `employee_status_history`; attendance/shift/leave/user columns, indexes, FKs; HR settings | No |
| 005 | `005-pos.js` | 4 | POS extensions, receipt/refund/sequence tables, POS settings | No |

**Order matters.** 005 depends on `menu_items`, `pos_orders`, `pos_order_items`,
`payments`, `pos_shifts`, `users`, `employees` and `settings` created by the
baseline and earlier migrations. Never reorder or rename a file: the ledger keys
on the filename.

---

## 2. What 005 changes

### Columns

| Table | Column | Purpose |
|---|---|---|
| `menu_items` | `is_taxable` BOOLEAN NOT NULL DEFAULT 1 | Every existing price is VAT-inclusive; exemption is now data-driven |
| `pos_order_items` | `is_taxable` BOOLEAN NOT NULL DEFAULT 1 | Snapshot of the tax treatment at the time of sale |
| `pos_orders` | `discount_status` ENUM(not_required,pending,approved,rejected) | Manager approval gate for Senior/PWD |
| `pos_orders` | `discount_reference`, `discount_holder_name` | ID number and name on the ID |
| `pos_orders` | `discount_approved_by`, `discount_approved_at` | Approval trail |
| `pos_orders` | `voided_by` | Actor who voided |
| `pos_orders` | `active_reservation_key` INT NULL | Unique guard: one active order per reservation; cleared on void/refund |
| `pos_shifts` | `terminal` VARCHAR(20) DEFAULT 'POS-1' | Terminal identity |
| `pos_shifts` | `variance`, `closed_by` | Cash reconciliation and closer |
| `pos_shifts` | UNIQUE expression index `pos_shifts_open_terminal_unique` | Terminal only while the shift is open (generated column replaced for TiDB compatibility) |
| `payments` | `paid_at`, `shift_id`, `request_key` CHAR(64) | Shift reconciliation and idempotent submission |

### Tables

| Table | Key guarantees |
|---|---|
| `pos_receipts` | `receipt_no` UNIQUE, `order_id` UNIQUE (one immutable snapshot per order), JSON line/payment snapshots |
| `pos_refunds` | `refund_no` UNIQUE, order/payment links, approval and processing timestamps |
| `pos_document_sequences` | `UNIQUE(scope, business_date)`; counter incremented under `SELECT … FOR UPDATE` |

### Indexes

- `pos_orders.order_no` (pre-existing UNIQUE)
- `pos_orders.active_reservation_key` UNIQUE
- `pos_shifts` UNIQUE expression index `pos_shifts_open_terminal_unique` (one open shift per terminal)
- `pos_shifts(terminal, status)`
- `payments.request_key` UNIQUE
- `payments(shift_id, method)`
- `pos_receipts.receipt_no`, `pos_receipts.order_id` UNIQUE
- `pos_refunds.refund_no` UNIQUE, `pos_refunds(order_id)`
- `pos_document_sequences(scope, business_date)` UNIQUE

### Settings seeded (INSERT IGNORE — existing values are never overwritten)

| Key | Default | Meaning |
|---|---|---|
| `pos_terminal_id` | `POS-1` | Terminal used for shift uniqueness |
| `pos_receipt_footer` | Internal receipt disclaimer | Printed at the bottom of receipts |

### Permissions

No `role_permissions` row is added or changed. P4 reuses the existing `pos`
module: `view`, `create`, `update`, and the existing `delete` flag for manager
approvals, voids and refunds. The live matrix stays at 28 rows.

---

## 3. Pre-migration backup

```bash
# Portable logical backup (no mysqldump required)
npm run db:backup

# Output
backups/<database>-<timestamp>.sql
backups/<database>-<timestamp>.sql.sha256
```

The backup includes schema and data for every base table and has been verified
to contain all tables. Before P4 the development database was backed up to
`backups/wildflour_restaurant-2026-11-26T13-02-30-025Z.sql` (34 tables, 245 rows,
SHA-256 recorded next to the file).

---

## 4. Applying on a new environment

```bash
# 1. Configure .env (production template: .env.production.example)
npm run db:status          # confirms pending migrations
npm run db:backup          # only if the database already holds data
npm run migrate            # applies 001–005 in order
npm run db:status          # must show 5 applied, 0 pending
npm run db:seed            # creates roles/permissions and the first admin if missing
```

`db:seed` is idempotent: it never overwrites the role matrix or existing user
passwords unless `resetAdmin` is explicitly requested.

---

## 5. Verification checklist

1. `npm run db:status` → 7 applied, 0 pending.
2. `SHOW TABLES LIKE 'pos%'` → 7 tables (`pos_orders`, `pos_order_items`,
   `pos_payments` is named `payments`, `pos_shifts`, `pos_receipts`,
   `pos_refunds`, `pos_document_sequences`).
3. `SHOW CREATE TABLE pos_shifts` contains the `pos_shifts_open_terminal_unique`
   UNIQUE expression index.
4. `SHOW CREATE TABLE payments` contains `request_key` UNIQUE.
5. `SELECT \`key\`, value FROM settings WHERE \`key\` LIKE 'pos\\_%'` → 2 rows.
6. `SELECT COUNT(*) FROM role_permissions` → 22 after the five-role consolidation.
7. `SELECT COUNT(*) FROM menu_items` → unchanged (27 on dev).
8. Re-running `npm run migrate` applies nothing.

Automated: `tests/p4-pos-migration.test.js` asserts all of the above, including
double execution of `up()`.

---

## 5.1 Migrations 006–007 (five-role ERP)

`006-inventory-core.js`

- Creates `inventory_categories`.
- Adds `inventory_items.category_id`, `expires_at`, `notes` and the category FK/index.
- Adds `stock_movements.supplier_id` + FK, the `issue` movement type, and two
  lookup indexes. Existing ledger rows are never rewritten.
- Seeds `inventory_allow_negative=0` and `inventory_expiry_warning_days=7` with
  `INSERT IGNORE`.

`007-role-consolidation.js`

- Moves every `users.role_id = manager` account to `administrator`.
- Deletes the retired manager role and its permission rows (no users remain).
- Renames display names: Admin, HR Staff, Inventory Staff, POS Staff,
  Reservation Staff; slugs are preserved.
- Rewrites the exact 22-row least-privilege matrix.
- Writes one `role_model.migrated` audit row.

Verification after applying both:

```sql
SELECT COUNT(*) FROM roles;              -- 5
SELECT COUNT(*) FROM role_permissions;   -- 22
SELECT COUNT(*) FROM users u JOIN roles r ON r.id=u.role_id WHERE r.slug='manager'; -- 0
SHOW TABLES LIKE 'inventory_categories'; -- 1 row
SHOW COLUMNS FROM inventory_items LIKE 'expires_at'; -- 1 row
```

Rollback: `006.down()` refuses while stock movements exist. `007.down()` restores
an empty Manager role and old display names but does **not** move Admin accounts
back; restore the pre-migration backup for a complete rollback.

---

## 6. Rollback strategy

`npm run db:rollback` calls `down()` on the latest batch. **005 down refuses to
run while any POS order, payment, shift, receipt, refund or sequence row exists** —
it throws instead of deleting history. To roll back a database that already has
POS activity:

1. Take a fresh backup.
2. Export the POS tables you need to keep.
3. Restore the pre-migration backup instead of running `down`, or delete the
   disposable data with explicit approval.
4. Restore the matching application version.

Code rollback is separate: redeploy the previous release archive and restart the
Node process; the database can remain at 005 because it is additive and older
code ignores the new columns (except POS UI, which the old release does not
serve).

---

## 7. Production notes

- The production database must be empty of application tables **or** already
  migrated; never run `database/testSetup.js` there (it refuses non-`_test`
  names anyway).
- Never copy development data into production. `backups/` is git-ignored and not
  part of the deployment package.
- Numbering uses Asia/Manila dates, counters reset daily; timestamps are stored
  UTC.
- Migration 005 needs MySQL 8.0+ for reserved-word handling, generated columns
  and JSON columns.
