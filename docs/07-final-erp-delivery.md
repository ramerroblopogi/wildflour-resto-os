# Wildflour Resto OS — Final ERP Delivery Report

**Delivery date:** 26 November 2026  
**Scope:** one consolidated implementation of Admin, HR, Inventory, POS, Reservations, Reports, integrations, security and package.  
**Database:** one shared MySQL schema, migrations `001`–`007`.

---

## 1. Final role model (exactly five)

| Display name | Slug (preserved) | Responsibility | Modules |
|---|---|---|---|
| Admin | `administrator` | Whole system, accounts, permissions, approvals, audit | All seven, full |
| HR Staff | `hr_staff` | Employees, attendance, schedules, leave, HR reports | Dashboard, HR (full), Reports |
| Inventory Staff | `inventory_staff` | Items, stock movements, suppliers, recipes, stock reports | Dashboard, Inventory (full), POS view (integration), Reports |
| POS Staff | `cashier` | Orders, payments, receipts, cashier shifts, POS reports | Dashboard, POS (view/create/update), Reservations view, Reports |
| Reservation Staff | `host` | Guests, bookings, tables, seating, reservation reports | Dashboard, Reservations (full), POS view, Reports |

`manager` was retired. Its approval duties now belong to Admin. Existing manager
accounts were moved to `administrator` by migration `007`; no account, employee
link or audit row was deleted. Slugs `host` and `cashier` were preserved so
existing routes, records and tests stay valid.

The live matrix has **22 permission rows**. Admin is the only role with the
`admin` module, approvals (`pos.delete`), and full cross-module access.

## 2. Modules delivered

### Admin management
- Account list, search and role/status filters.
- Create/edit individual accounts, link one employee to at most one login.
- Activate/deactivate with self-deactivation and last-admin guards.
- Admin password reset with bcrypt hashing (minimum 10 characters, letter and number).
- Editable permission matrix for the four non-Admin roles; Admin permissions are fixed.
- Audit log viewer with filters and CSV export.
- System health page with schema, migrations, counts and runtime.
- Role-specific oversight dashboard and exports.

### HR
All verified P3 behaviour is preserved: employee directory and profiles,
departments and positions, attendance and clock-in/out, schedules, leave
requests and types, HR dashboard and self-service. Employee deactivation now
immediately blocks operational modules on every protected route. Employee
profiles link to account creation for Admin.

### Inventory
- Items with SKU, unit, category, supplier, storage area, reorder threshold,
  unit cost, expiry date and notes.
- Stock-in, stock-out, waste and signed adjustments, each with a reason where
  required and an append-only `stock_movements` ledger row carrying the running
  balance, actor and reference.
- Low-stock, out-of-stock and expiry alerts.
- Suppliers with contact details, active state and receiving history through
  stock movements.
- Categories.
- Recipe mapping per menu item, with missing-recipe coverage reporting.
- Stock and movement reports plus CSV exports and usage totals.
- Negative stock is refused by default; an explicit `inventory_allow_negative`
  setting can allow it.

### POS (preserved and extended)
All P4 behaviour remains: VAT-inclusive pricing, Senior/PWD calculation with
Admin approval, split payments, cash/GCash/Maya/bank/external card, immutable
receipts, void/refund, shifts and reconciliation, reservation-linked orders and
duplicate-payment prevention.

New in this delivery:
- Payment now deducts ingredient quantities inside the same database
  transaction. A shortage rolls the whole payment back.
- `stock_deducted_at` / `stock_restored_at` make consumption and reversal
  exactly-once; duplicate retries return the original payment.
- Voided unpaid orders never touched stock, so no reversal is fabricated.
- Refunds write positive `restore` movements once.
- Menu items without a recipe are flagged; they are not silently assigned
  invented quantities.
- Self-approval is blocked: the account that created or captured an order
  cannot approve its discount.

### Reservations
All P2/P3 reservation behaviour is preserved: conflict-safe booking, guest
records, table assignment, calendar, public booking paths (staff-authenticated
in this deployment), status history and audit.

New: when a seated reservation's linked order is fully paid, the reservation is
marked `completed`, its status history is written and its tables are released —
all in the payment transaction. Unpaid orders leave the booking seated.

### Reports
Sections are loaded only for the operational owner of each module:

| Section | Visible to |
|---|---|
| Sales and payment methods | Admin, POS Staff |
| Reservations and table utilisation | Admin, Reservation Staff |
| Inventory, stock value, movements, usage | Admin, Inventory Staff |
| HR attendance, headcount, employee records | Admin, HR Staff |
| Audit activity | Admin |

CSV exports exist for sales, payments, current stock, movements, usage,
reservations, attendance, employee records and audit. Exports re-check both the
`reports` module and the underlying module.

## 3. Integration flows

1. **Reservation → POS:** seated booking is selectable in POS; one active order
   per reservation is enforced by a unique key; payment completes the booking
   and releases the table; void clears the active key without touching history.
2. **POS → Inventory:** paid order → recipe aggregation → row-locked stock
   check → sale movements → item balances → low-stock alerts. Refund → restore
   movements. Duplicate or retried payments cannot double-deduct.
3. **HR → every module:** the employee record is authoritative; POS sales and
   shifts require an active linked employee; inactive employees are refused on
   every permission-protected route; operational rows record the employee/user.
4. **Admin → every module:** accounts, roles, permissions, approvals, audit and
   business summaries come from one interface.

## 4. Database and migrations

| Migration | Purpose |
|---|---|
| `001-baseline.js` | Existing schema ledger |
| `002-auth-hardening.js` | Sessions, lockout, audit, password metadata |
| `003-reservations.js` | Reservation/tables extensions |
| `004-hr-management.js` | HR extensions, leave types, status history |
| `005-pos.js` | POS extensions, receipts, refunds, sequences |
| `006-inventory-core.js` | Categories, item category/expiry/notes, stock supplier/movement types |
| `007-role-consolidation.js` | Five-role matrix, manager account migration, display names |

Development database was backed up before migration to
`backups/wildflour_restaurant-2026-11-26T15-08-28-632Z.sql`
(SHA-256 `9e0ad713321974de164bc687d432b7b8475fae0a0bd0babf058f2619da18c02d`).
After migration: 5 roles, 22 permission rows, 6 accounts (manager account now
Admin), 18 inventory items, 6 suppliers and 51 existing recipe lines preserved.

## 5. Test and verification results

- `npm test`: **20 suites, 173 tests, all passed**, exit code 0.
- Existing P1–P4 suites were not weakened; their role fixtures and count
  assertions were updated to the approved five-role model.
- New suites cover stock ledger integrity, insufficient-stock rollback,
  exactly-once POS deduction, refund restoration, missing recipes, admin account
  lifecycle, permission editing enforcement, report scoping, CSV exports,
  inactive-employee blocking, reservation completion/table release and
  self-approval prevention.
- Live development HTTP pass with real accounts: 41 page requests across all
  five roles plus the migrated manager account. Every permitted page returned
  200; every out-of-scope page returned 403. No 500 response or render error.
- Inventory item detail, recipe editor, category page and sales CSV were opened
  against the migrated development data.

## 6. Security controls

- bcrypt (12 rounds) password hashing; no plaintext password storage.
- Unique individual accounts; one employee link per account.
- MySQL-backed sessions, session rotation on login, HttpOnly/SameSite cookies,
  secure cookies in production.
- Login throttling and temporary lockout.
- CSRF token required on every state-changing request.
- Server-side RBAC on every protected route, plus module-ownership checks in
  services and report exports.
- Inactive employee records denied before the permission check completes.
- Admin self-deactivation and last-admin removal blocked; own role changes blocked.
- Self-approval of financial discounts blocked.
- Parameterized Sequelize queries; output escaped by Handlebars.
- CSP, HSTS (production), nosniff, frame denial, referrer and permissions policy.
- Audit rows for sign-in/out, account changes, permissions, stock movements,
  POS payments/voids/refunds, approvals and reservation transitions.

## 7. Known limitations

See `known-limitations.md`. The main ones: no menu/pricing administration UI;
purchase orders are represented by receiving movements, not a PO workflow; no
payroll/accounting/CRM by design; no email/SMS delivery; Hostinger runtime is
still not verified from the project; dependency advisories from P4 remain
unpatched until authorized.

## 8. Deployment and rollback

Use `production-deployment-guide.md`, `deployment-checklist.md` and
`hostinger-compatibility.md`.

Rollback of this delivery is restore-from-backup. Migration `007` moves accounts
to Admin and removes the retired role; `down()` recreates an empty Manager role
but deliberately does not move accounts back, because that would silently remove
Admin access. Restore the pre-migration backup for a true rollback.
