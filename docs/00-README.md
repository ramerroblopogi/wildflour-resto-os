# Wildflour Café + Bakery — Resto OS
## Documentation index · P1–P6 complete — final five-role ERP

**Project:** `C:\laragon\www\wildflour_restaurant`
**Framework:** XianFire (Express + Sequelize/MySQL + Handlebars `.xian`)
**Phase 1 design pack:** 25 November 2026
**P1 implementation:** 25 November 2026 — authentication, RBAC, CSRF, audit, branded shell, migrations, tests
**P2 implementation:** 25–26 November 2026 — reservations, guests, tables, public booking, row-locked conflict prevention, regression tests
**P3 implementation:** 26 November 2026 — employees, attendance, shifts, leave, HR dashboard, self-service
**P4 implementation:** 26 November 2026 — POS core: menu cart, VAT-inclusive pricing, Senior/PWD approval, split payments, receipts, void/refund, cashier shifts and reconciliation
**P5/P6 implementation:** 26 November 2026 — Inventory module, POS→Inventory deduction/restoration, reservation completion, Admin users/roles/audit, role dashboards and reports. **Final delivery: 20 suites / 173 tests pass.** See [`07-final-erp-delivery.md`](07-final-erp-delivery.md).

> **Live-schema correction:** the database was **not empty** when P1 began. It already contained 28 tables and 6 seeded users. P1 was adapted to that schema instead of creating parallel tables. A full backup was taken before any change. See [`05-live-schema-reconciliation.md`](05-live-schema-reconciliation.md).

---

## Read in this order

| # | Document | What it answers |
|---|---|---|
| 1 | [`01-project-inspection.md`](01-project-inspection.md) | Original scaffold analysis, XianFire behaviour, 17 findings to fix (with a correction note on the live DB) |
| 2 | [`02-database-architecture.md`](02-database-architecture.md) | Target integrated schema, invariants, reservation conflict prevention, POS→inventory protocol |
| 3 | [`schema.proposed.sql`](schema.proposed.sql) | Target schema as reference DDL — **documentation only, not executed** |
| 4 | [`03-brand-and-ui-system.md`](03-brand-and-ui-system.md) | Verified public brand research, palette, typography, shell, components, screen specs |
| 5 | [`04-implementation-roadmap.md`](04-implementation-roadmap.md) | Phases P1–P7, file/route maps, RBAC matrix, security and test plans |
| 6 | [`05-live-schema-reconciliation.md`](05-live-schema-reconciliation.md) | **What the database actually contained**, how P1 adapted, and remaining schema decisions |
| 7 | [`06-hr-management.md`](06-hr-management.md) | **P3 HR:** schema and relationships, migration 004, permissions, attendance/shift/leave rules, timezone handling, tests, limitations |
| 8 | [`07-final-erp-delivery.md`](07-final-erp-delivery.md) | **Final five-role ERP:** modules, integrations, migrations 006–007, test results, security, package and limitations |

---

## Current state

### Source tree

The original XianFire scaffold is preserved (`.xian` views, named-export controllers, Sequelize, session auth, framework utilities). P1 added:

- `config/env.js` — dotenv-based configuration, no hardcoded secrets in code
- `database/` — safe versioned migration runner, baseline schema, seeder, test-DB builder
- `models/` — Sequelize mappings for the **existing** snake_case tables (users, roles, role permissions, employees, audit, sessions, settings, menu, inventory) plus the P2 reservation models and the P3 HR models (departments, positions, attendance, shifts, leave types, leave requests, employment-status history)
- `middleware/` — async wrapper, CSRF, auth/RBAC, locals, validation, 404/error handling
- `services/` — audit log, persistent MySQL session store, reservations, and HR (time/validation/scope, employees, attendance, shifts, leave, dashboard)
- `controllers/` — hardened auth, real-data dashboard, admin system page, reservations, and HR pages/actions
- `views/` — branded shell partials, login, staff-accounts, password help, sign-out confirm, dashboard, system health, reservations, HR dashboard/directory/profile/attendance/schedule/leave/self-service, 403/404/500
- `public/css/wildflour.css` — self-contained design system (works offline)
- `tests/` — 17 Jest + Supertest suites, **150** integration tests

### Database

- **Dev DB:** `wildflour_restaurant` — pre-existing tables and rows preserved; P1 added 3 user columns + `sessions` + `schema_migrations`; P2 added `guests`, `reservation_tables`, `reservation_status_history`; P3 added `leave_types`, `employee_status_history` and additive HR columns (see doc 06)
- **Dev migrations applied:** 5 (`001`, `002`/`003` batch 2, `004` batch 3, `005` batch 4) — re-running the runner is a no-op
- **Test DB:** `wildflour_restaurant_test` — disposable, rebuilt from `database/schema/baseline.sql` + migrations + seed on every `npm test`
- **Backups:** before P1 `database/backups/wildflour_restaurant_20261125_021357.sql`; before P2 `…_025411_pre_p2.sql`; before P3 `database/backups/wildflour_restaurant_20261126_pre_p3.sql`; before P4 `backups/wildflour_restaurant-2026-11-26T13-02-30-025Z.sql` (34 tables, 245 rows, SHA-256 alongside)
- **Dangerous `sync({ force: true })`:** removed; root `migrate.js` now delegates to the safe runner

---

## P1 delivered (all verified)

| Capability | Evidence |
|---|---|
| Versioned migrations | `db:status` → 2 applied, 0 pending; runner idempotency test |
| Persistent sessions | `sessions` table rows; session ID rotates at login |
| Login throttling | 5 failures lock the account; correct password returns 429 while locked |
| Generic auth errors | No user enumeration; inactive accounts rejected |
| CSRF protection | POST without token → 403; form + `X-CSRF-Token` supported |
| Server-side RBAC | Host receives 403 on `/admin/system`; administrator 200 |
| Audit logging | `auth.login`, `auth.logout`, `auth.login_failed`, `auth.login_blocked`, `auth.register_blocked` rows |
| Branded shell | Real-data dashboard, system health page, offline CSS, CSP headers |
| Secure sessions | HttpOnly, SameSite=Lax, `secure` in production, 8h lifetime |
| Tests | **16/16 PASS** (`npm test`) |

**Smoke test (live HTTP):** `/login` 200 → POST 302 → `/dashboard` 200 → `/admin/system` 200 → POST `/logout` 302 → `/dashboard` 302. CSP present, audit rows written.

---

## Business decisions approved

1. **Deduction trigger:** at successful payment, exactly-once via transaction + idempotency key.
2. **Negative stock:** blocked by default; manager-only exception with reason and audit.
3. **Tax:** configurable 12% VAT-inclusive default, no double-charging, supports exempt treatments.
4. **Reservations:** staff-managed **and** public booking with server-side availability and configurable confirmation.

## Schema decisions (resolved / still open)

1. Guest profiles: ✅ resolved in P2 — `guests` table + `reservations.guest_id`.
2. Combined tables: ✅ resolved in P2 — `reservation_tables` join table.
3. Tax-exempt items: ✅ resolved in P4 — `menu_items.is_taxable` and `pos_order_items.is_taxable`.
4. Receipts/refunds: ✅ resolved in P4 — `pos_receipts` (immutable snapshot) and `pos_refunds` (approval trail).
5. Stock idempotency: add unique index on `stock_movements(reference_type, reference_id, inventory_item_id, type)`? *(Recommended: P5, table is empty.)*

---

## P2 delivered (verified)

| Capability | Evidence |
|---|---|
| Guest profiles + combined tables | `guests`, `reservation_tables`, `reservation_status_history` (migration 003) |
| Staff + public reservation flow | list, calendar, create, edit, detail, transition, cancel, public booking |
| Conflict prevention | `SELECT … FOR UPDATE` on `restaurant_tables` in deterministic id order inside one transaction; loser gets 409 |
| Real concurrency test | `p2-concurrency.test.js` (3 tests) — blocking observed, exactly one booking created |
| Workflow regression | `p2-reservations-workflows.test.js` (9 tests) over real HTTP |
| `restaurant_tables.status` | real-time floor state only; booking creation no longer sets `reserved` |

**Known limitation:** the locking guarantee assumes a single MySQL instance.

---

## P3 delivered (verified)

| Capability | Evidence |
|---|---|
| Employee directory + profile | search, department/position/status filters, pagination, create/edit/deactivate |
| Employment history | `employee_status_history` rows written on every status change |
| Attendance | clock-in/out, late and undertime minutes, one row per employee-day (unique index + row lock), derived absences |
| Shifts | create/edit/cancel, overlap detection under locks, weekly grid |
| Leave | configurable types, request, approve/reject/cancel, optional allowance, history |
| HR dashboard | live counts for active/present/late/absent/on-leave/upcoming/pending |
| Permissions | 3 roles hold the existing `hr` row (Admin/HR full, Manager no delete); the other 3 get self-service only; **no permission row added** |
| Privacy | contact/emergency/rate data excluded from the directory, shown on the profile only to HR or the employee |
| Tests | 65 new tests across 7 suites; full run **93/93 pass**, 12 suites |

Full detail — schema, migration 004, rules, timezone handling, limitations — is in [`06-hr-management.md`](06-hr-management.md).

---

## P4 delivered (verified)

| Capability | Evidence |
|---|---|
| POS dashboard + order history | live shift, today totals, menu count, seated reservations, order lookup |
| Menu → cart → order | server-priced lines, quantity limits, add/remove, notes, takeaway/dine-in |
| VAT-inclusive pricing | 12% extracted, never added; ₱1,120 → VAT ₱120 |
| Senior/PWD | VAT removed, then 20%; ₱1,120 → ₱800; ID and holder recorded; manager approval required |
| Split payments | cash + GCash/Maya/bank/external card, reference numbers, change, idempotent request key |
| Receipts | one immutable snapshot per order, `RCPT-YYYYMMDD-NNNN`, browser print |
| Void / refund | void unpaid only; full refund of paid orders; both require `pos.delete` + reason + audit |
| Cashier shifts | `POS-1`, one open per terminal (DB guard), float, expected cash, counted cash, variance |
| Reservation link | only `seated`; one active order per reservation; void frees the slot without altering P2 |
| Permissions | five-role matrix (`22` rows); `manager` retired into Admin |
| Tests | 57 new P4 tests; full run **150/150 pass**, 17 suites |

**Current state — final five-role ERP delivered.** Inventory, POS→Inventory deduction, reservation completion, Admin account/permission/audit management, role dashboards, reports and CSV exports are implemented. Exactly five active roles exist: Admin, HR Staff, Inventory Staff, POS Staff and Reservation Staff. Historical P1–P4 sections below remain as the phase record.

See [`p4-test-report.md`](p4-test-report.md), [`browser-verification.md`](browser-verification.md), [`security-audit.md`](security-audit.md), [`database-migration-inventory.md`](database-migration-inventory.md), and the Hostinger set: [`production-deployment-guide.md`](production-deployment-guide.md), [`hostinger-compatibility.md`](hostinger-compatibility.md), [`deployment-checklist.md`](deployment-checklist.md), [`known-limitations.md`](known-limitations.md).

---

## Safety record

- Full dev-DB backup taken before every migration batch (P1, P2, P3, P4); schema snapshot stored beside it.
- All schema changes are additive; no table, column or row is deleted by a migration.
- Test suite never touches the development database (separate `_test` DB, guarded by name check).
- Secrets live in `.env` (git-ignored); `.env.example` documents them without values.
