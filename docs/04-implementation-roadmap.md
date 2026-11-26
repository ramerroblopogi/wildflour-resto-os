# 04 — Implementation Roadmap, RBAC, Routes & QA Plan

**Status (updated 26 Nov 2026):** P1–P6 are delivered as one five-role ERP. This roadmap is retained as the phase plan; the authoritative final state is in `07-final-erp-delivery.md`. The “planning only” wording below records the original Phase 1 delivery.

---

## 1. Delivery phases and exit criteria

| Phase | Goal | Key work | Exit criteria (must all pass) |
|---|---|---|---|
| **P0** ✅ | Understand & design | Inspection, schema design, brand system, this roadmap | Documents reviewed; open decisions answered |
| **P1** ✅ | Foundation, security, shell | Env config, migration runner, RBAC + CSRF + sessions, error handling, `.xian` shell, branding, login, dashboard skeleton | **Delivered 25 Nov 2026:** admin login, 403 on forbidden route, 2 migrations applied + idempotent, no `sync({force})`, offline shell, 15/15 tests pass. See `05-live-schema-reconciliation.md`. |
| **P2** | Reservations | Guests, tables, calendar, CRUD, status machine, conflict prevention, reports, POS link *stub* | Concurrent double-booking test fails safely; invalid transitions → 409; calendar + list + drawer work |
| **P3** ✅ | HR | Employees, departments/positions, attendance, shifts, leave types + approval, HR dashboard, self-service | **Delivered 26 Nov 2026:** one attendance row/employee-day enforced by unique index + row lock; overlapping shifts rejected under locks; leave approval audited and self-review blocked; six-role permission matrix enforced server-side; **93/93 tests pass** (12 suites). See `06-hr-management.md`. Cashier-shift/POS gating moves to P4 with POS. |
| **P4** ✅ | POS | **Delivered 26 Nov 2026:** menu selection, cart, orders, VAT-inclusive pricing, Senior/PWD with manager approval, split payments, immutable receipts, void/refund, shift open/close + reconciliation, reservation→order link. Modifiers and menu administration remain out of scope (P6). | Server-side totals match recomputation; payment recorded (never claimed as gateway-processed); void/refund require permission + reason; receipt immutable. **150/150 tests pass (17 suites); browser pass at 1440/1024/390 with no unexpected errors.** See `p4-test-report.md`. |
| **P5** | Inventory + integration | Units, ingredients, suppliers, receipts, adjustments, waste, counts, recipes, ledger, deduction/restoration | Exactly-once deduction under concurrency; restoration once per refund reference; unmapped items reported; stock never negative unless configured |
| **P6** | Dashboard, admin, reporting | Role dashboards, reports, CSV exports, audit viewer, settings, users/roles UI, menu/pricing admin, monitoring | Each role sees only permitted data; exports audited and capped; audit diff works; settings changes audited |
| **P7** | QA & handover | Jest/Supertest suite, seeders, performance pass, demo script, final docs | Full test suite green on test DB; seed reproducible; demo run-through documented |

**Rule:** no phase starts before the previous phase's exit criteria are demonstrated. Each phase ends with a screenshot-free functional checklist and a `npm test` run.

---

## 2. Framework-preserving file map

Existing files stay; new files are added alongside them. No `create.js` regeneration.

```
wildflour_restaurant/
├─ index.js                     # extended: middleware order, error handlers, session store, view locals
├─ routes/
│  ├─ index.js                  # single mount point (existing convention) + module routers
│  ├─ auth.js  reservations.js  pos.js  inventory.js  hr.js  admin.js
├─ middleware/
│  ├─ auth.js                   # loadUser, requireAuth, requireGuest, requirePermission, requirePosAccess
│  ├─ csrf.js                   # session-bound token, verify on POST/PUT/PATCH/DELETE
│  ├─ audit.js                  # audit(req, {action,module,entity,...}) — writes in caller's transaction
│  ├─ validate.js               # schema-ish validator helpers (no new dep)
│  ├─ errors.js                 # 404 + central error handler
│  └─ locals.js                 # res.locals: currentUser, can(), formatMoney, activeShift
├─ services/
│  ├─ reservationService.js     # availability, transitions, linking to orders
│  ├─ posService.js             # cart recalculation, order state machine, payments
│  ├─ inventoryService.js       # consumeForOrder, restoreForRefund, adjust, receive, count
│  ├─ hrService.js              # attendance, leave approval, cashier shift rules
│  ├─ pricingService.js         # line/order totals, tax (inclusive/exclusive), discounts
│  ├─ receiptService.js         # immutable snapshot + numbering
│  ├─ reportService.js          # all report queries (single place, indexed)
│  ├─ settingsService.js        # typed get/set with cache
│  └─ auditService.js
├─ models/                      # one file per table, per doc 02
│  ├─ db.js  userModel.js       # existing (extended)
│  ├─ roleModel.js  permissionModel.js  rolePermissionModel.js
│  ├─ departmentModel.js  positionModel.js  employeeModel.js
│  ├─ attendanceModel.js  shiftModel.js  leaveTypeModel.js  leaveRequestModel.js  cashierShiftModel.js
│  ├─ guestModel.js  tableModel.js  reservationModel.js  reservationTableModel.js
│  ├─ menuCategoryModel.js  menuItemModel.js  modifierGroupModel.js  modifierOptionModel.js  taxRateModel.js  discountModel.js
│  ├─ orderModel.js  orderItemModel.js  orderItemModifierModel.js  paymentModel.js  refundModel.js  receiptModel.js
│  ├─ unitModel.js  ingredientModel.js  supplierModel.js  supplierIngredientModel.js  recipeModel.js
│  ├─ stockReceiptModel.js  stockReceiptItemModel.js  stockAdjustmentModel.js  stockAdjustmentItemModel.js
│  ├─ wasteLogModel.js  inventoryCountModel.js  inventoryCountItemModel.js  stockMovementModel.js
│  └─ auditLogModel.js  settingModel.js  openingHourModel.js
├─ controllers/
│  ├─ authController.js  homeController.js    # existing, hardened
│  ├─ dashboardController.js
│  ├─ reservationController.js  guestController.js  tableController.js
│  ├─ posController.js  menuController.js  paymentController.js
│  ├─ inventoryController.js  recipeController.js  supplierController.js
│  ├─ employeeController.js  attendanceController.js  shiftController.js  leaveController.js
│  ├─ userController.js  roleController.js  settingsController.js  reportController.js  auditController.js
├─ database/
│  ├─ migrations/  (001-rbac.js … 006-audit-settings.js)
│  ├─ seeders/     (roles, permissions, admin, units, settings, sample menu)
│  └─ migrate.js   (new versioned runner; replaces force-sync usage)
├─ views/
│  ├─ layouts?  → not added; shell partials instead (framework has no layout engine)
│  ├─ partials/ head sidebar topbar flash page-header badge pagination empty-state confirm-dialog footer
│  ├─ auth/ login.xian register-invite.xian forgotpassword.xian
│  ├─ dashboard/ index.xian
│  ├─ reservations/ index.xian calendar.xian form.xian show.xian
│  ├─ pos/ index.xian payment.xian receipt.xian shift.xian
│  ├─ inventory/ index.xian show.xian receive.xian adjust.xian waste.xian count.xian recipes.xian suppliers.xian
│  ├─ hr/ employees/*.xian attendance/*.xian shifts/*.xian leave/*.xian
│  └─ admin/ users/*.xian roles/*.xian settings/*.xian reports/*.xian audit/*.xian menu/*.xian
├─ public/
│  ├─ css/wildflour.css
│  ├─ js/ pos.js calendar.js confirm.js forms.js
│  └─ uploads/menu/            # validated uploads only
└─ tests/
   ├─ unit/ pricing.test.js availability.test.js units.test.js permissions.test.js
   └─ integration/ reservations.test.js pos.test.js inventory.test.js hr.test.js rbac.test.js
```

---

## 3. Route map

`GET` pages render `.xian`; `POST`/`PATCH`/`DELETE` mutate and redirect with flash (or JSON for POS fetch calls). Every mutating route carries `requireAuth` + `requirePermission` + CSRF verification.

> **P4 implementation note:** the live permission matrix has no `pos.operate`,
> `pos.discount`, `pos.void` or `pos.refund` flags. P4 maps the cart/order/payment
> routes to `pos.create`/`pos.update`, and manager approvals, voids and refunds to
> the existing `pos.delete` flag. No permission row was invented.

### Auth & shell
| Method | Path | Controller | Permission |
|---|---|---|---|
| GET | `/` | home | public (redirects: auth → dashboard, else → login) |
| GET/POST | `/login` | auth.loginPage / loginUser | public (rate-limited) |
| GET | `/logout` → **POST** `/logout` | auth.logoutUser | authenticated + CSRF |
| GET | `/forgot-password` | auth.forgotPasswordPage | public (documented as unavailable until mail is configured) |
| GET | `/dashboard` | dashboard.index | `dashboard.view` |

### Reservations
| Method | Path | Permission |
|---|---|---|
| GET | `/reservations` (list), `/reservations/calendar` | `reservations.view` |
| GET | `/reservations/new`, `/reservations/:id` | `reservations.view` |
| POST | `/reservations` | `reservations.manage` |
| PATCH | `/reservations/:id` | `reservations.manage` |
| POST | `/reservations/:id/transition` | `reservations.manage` |
| POST | `/reservations/:id/cancel` | `reservations.manage` |
| POST | `/reservations/:id/order` | `reservations.manage` + `pos.operate` |
| GET | `/api/tables/availability?date=&start=&end=&party=` | `reservations.view` |
| GET/POST/PATCH | `/guests`, `/guests/:id` | `guests.manage` |
| GET/POST/PATCH | `/tables`, `/tables/:id` | `tables.manage` |
| GET | `/reservations/reports` | `reports.view` |

### POS
| Method | Path | Permission |
|---|---|---|
| GET | `/pos` | `pos.operate` |
| POST | `/pos/orders` (create), `/:id/items`, `/:id/items/:itemId` (qty/void) | `pos.operate` |
| POST | `/pos/orders/:id/discount` | `pos.discount` |
| POST | `/pos/orders/:id/pay` | `pos.operate` |
| POST | `/pos/orders/:id/void` | `pos.void` |
| POST | `/pos/orders/:id/refund` | `pos.refund` |
| GET | `/pos/orders/:id/receipt` (+ `/print`) | `pos.operate` |
| POST | `/pos/shifts/open`, `/pos/shifts/:id/close` | `pos.operate` |
| GET | `/pos/reports/sales` | `reports.view` |
| GET | `/menu` (read), `/admin/menu` (manage) | `menu.view` / `menu.manage` |

### Inventory
| Method | Path | Permission |
|---|---|---|
| GET | `/inventory` | `inventory.view` |
| GET | `/inventory/:id` (ledger) | `inventory.view` |
| POST | `/inventory/receipts` (+ post) | `inventory.receive` |
| POST | `/inventory/adjustments` (+ approve/post) | `inventory.adjust` |
| POST | `/inventory/waste` | `inventory.waste` |
| GET/POST | `/inventory/counts` (+ `/:id/finalize`) | `inventory.count` |
| GET | `/inventory/exceptions` | `inventory.view` |
| GET/POST/PATCH | `/suppliers` | `suppliers.manage` |
| GET | `/recipes` | `recipes.view` |
| POST/PATCH/DELETE | `/recipes/:menuItemId` | `recipes.manage` |
| GET | `/inventory/reports` | `reports.view` |

### HR
| Method | Path | Permission |
|---|---|---|
| GET | `/hr/employees`, `/hr/employees/:id` | `hr.view` |
| POST/PATCH | `/hr/employees` | `hr.manage` |
| GET | `/hr/attendance` | `hr.view` |
| POST | `/hr/attendance` (+ edit) | `hr.attendance.manage` |
| GET/POST | `/hr/shifts` | `hr.shift.manage` |
| GET | `/hr/leave`, POST approve/reject | `hr.leave.approve` |
| GET | `/hr/cashier-shifts` | `hr.view` |
| GET | `/hr/reports` | `hr.view` |

**P3 note:** the live matrix stores one row per (role, module) with four CRUD flags, so P3 implemented
HR at that granularity — `hr.view` / `hr.create` / `hr.update` / `hr.delete` — instead of the
sub-permissions sketched above. Employees additionally get self-service routes (`/hr/me`,
clock-in/out, own leave) that require only a signed-in account linked to an employee record. The
implemented route table is in `06-hr-management.md` §11.

### Admin
| Method | Path | Permission |
|---|---|---|
| GET/POST/PATCH | `/admin/users` | `users.manage` |
| GET/POST/PATCH | `/admin/roles` | `roles.manage` |
| GET/POST | `/admin/settings` | `settings.manage` |
| GET | `/admin/audit` | `audit.view` |
| GET | `/admin/reports/*`, `/admin/exports/*.csv` | `reports.view` / `reports.export` |
| GET | `/admin/system` (health, DB, errors summary) | `settings.manage` |

---

## 4. Permission matrix

`✓` = granted · `—` = denied. Enforced by `requirePermission`; role screens only mirror it.

| Permission | Host | Cashier | Inventory | HR | Manager | Admin |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| `dashboard.view` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `reservations.view` | ✓ | ✓ | — | — | ✓ | ✓ |
| `reservations.manage` | ✓ | — | — | — | ✓ | ✓ |
| `guests.manage` | ✓ | — | — | — | ✓ | ✓ |
| `tables.manage` | ✓ | — | — | — | ✓ | ✓ |
| `menu.view` | ✓ | ✓ | ✓ | — | ✓ | ✓ |
| `menu.manage` | — | — | — | — | ✓ | ✓ |
| `pricing.manage` | — | — | — | — | ✓ | ✓ |
| `pos.operate` | — | ✓ | — | — | ✓ | ✓ |
| `pos.discount` | — | ✓* | — | — | ✓ | ✓ |
| `pos.void` | — | — | — | — | ✓ | ✓ |
| `pos.refund` | — | — | — | — | ✓ | ✓ |
| `inventory.view` | — | — | ✓ | — | ✓ | ✓ |
| `inventory.receive` | — | — | ✓ | — | ✓ | ✓ |
| `inventory.adjust` | — | — | ✓ | — | ✓ | ✓ |
| `inventory.waste` | — | — | ✓ | — | ✓ | ✓ |
| `inventory.count` | — | — | ✓ | — | ✓ | ✓ |
| `suppliers.manage` | — | — | ✓ | — | ✓ | ✓ |
| `recipes.view` | — | — | ✓ | — | ✓ | ✓ |
| `recipes.manage` | — | — | — | — | ✓ | ✓ |
| `hr.view` | — | — | — | ✓ | ✓ | ✓ |
| `hr.manage` | — | — | — | ✓ | ✓ | ✓ |
| `hr.attendance.manage` | — | — | — | ✓ | ✓ | ✓ |
| `hr.shift.manage` | — | — | — | ✓ | ✓ | ✓ |
| `hr.leave.approve` | — | — | — | ✓ | ✓ | ✓ |
| `hr.sensitive.view` | — | — | — | ✓ | ✓ | ✓ |
| `reports.view` | — | — | — | — | ✓ | ✓ |
| `reports.export` | — | — | — | — | ✓ | ✓ |
| `audit.view` | — | — | — | — | ✓ | ✓ |
| `users.manage` | — | — | — | — | — | ✓ |
| `roles.manage` | — | — | — | — | — | ✓ |
| `settings.manage` | — | — | — | — | — | ✓ |

\* Cashier may only apply **pre-approved, active** discounts; any discount flagged `requiresApproval`, any manual price override, and discounts above `pos.discountLimit` need `pos.discount` + manager confirmation. Host has no POS access by default (can be granted per-user later without schema change — permissions are data).

**Special server rules beyond the matrix**
- Any user with `pos.operate` must have a linked `Employees` row in `active`/`probationary` status and `Users.isActive = 1`; otherwise login succeeds but POS routes return 403 with "No active employee record".
- Manager/Admin cannot void or refund their own sale without a second approver when `pos.dualApproval = true` (setting).
- HR Staff cannot grant themselves a role; `users.manage` is Admin-only.

---

## 5. Integration contracts

### 5.1 Reservation → POS
- `POST /reservations/:id/order` starts a transaction: verify reservation is `confirmed|seated`, lock tables, ensure no open order exists for the reservation, create `Orders` with `reservationId`, `tableId` (primary table), `guestId`, shift + cashier, transition reservation to `seated` and write `ReservationStatusHistories`.
- One open order per reservation at a time (`orderService` check + index on `Orders(reservationId, status)`).
- Completing payment closes the order; completing the reservation requires no open orders.
- Cancelling a reservation with an open order is blocked with a clear message (void the order first).

### 5.2 HR → POS
- Cashier identity is always derived from `req.user.employee` — never from a posted `employeeId`.
- `CashierShifts` require an active employee, an active linked user, and no existing open shift for that terminal.
- Order rows store `cashierShiftId`; shift close computes expected cash from `Payments` of method `cash` in that shift, compares with `closingCount`, stores `variance`, and writes an audit row.
- POS is unreachable without an open shift; shift close blocks new orders on that terminal.

### 5.3 HR → Admin
- `Users.employeeId` is the single source of the employee↔account link; HR changes employment status to `separated` and the account is deactivated in the same service call (audited).
- Sensitive employee fields are filtered by a column whitelist based on `hr.sensitive.view`.

### 5.4 POS → Inventory
Full protocol in doc 02 §11. Summary: deduction happens once at the configured trigger inside a transaction that locks the order and the ingredient rows; `stock_movements` is the ledger; `UNIQUE(orderItemId, type, referenceId)` guarantees idempotency; restoration is only via void/refund with its own reference; missing recipes are flagged, never guessed.

---

## 6. Security plan

| Control | Implementation |
|---|---|
| Password storage | bcrypt cost 12; `passwordChangedAt`; no password in logs/audit |
| Session | Secret from env; `httpOnly`, `sameSite: 'lax'`, `secure` in production; regenerate session on login; destroy on logout; persistent store (dependency decision in P1) |
| CSRF | Per-session token in hidden field + `X-CSRF-Token` for fetch; verified on every unsafe method |
| Authorization | `requireAuth` + `requirePermission` on every route; permission data from `role_permissions`, cached per session and invalidated on role change |
| Login throttling | Per-email + per-IP counters with lockout (`failedLoginCount`, `lockedUntil`) |
| Input validation | Type/length/enum/range checks server-side; Sequelize parameterization; no raw string interpolation into SQL |
| XSS | Handlebars escaping; no triple-stash with user data; uploaded filenames randomized |
| Uploads | Allow-list jpg/png/webp, ≤ 2 MB, verify magic bytes, store under `public/uploads/menu/` with generated names |
| IDOR | Every `/:id` fetch scoped by permission and, for cashier, by shift/ownership rules |
| Mass assignment | Explicit field lists per controller — never `Model.create(req.body)` |
| Audit | Sensitive mutations write `AuditLogs` with redacted diffs in the same transaction |
| Secrets | `.env` (git-ignored) + `.env.example`; DB user is **not** root in production |
| Error handling | Generic client message + request id; stack traces only server-side |
| Exports | Permission-gated, date-range capped, audited; CSV formula-injection escaping (`=`, `+`, `-`, `@` prefixes) |
| Headers | CSP, `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors — set in `index.js` |

---

## 7. QA strategy

**Tooling (to be installed in P1/P7, with the user's approval):** `jest`, `supertest`, disposable test schema `wildflour_restaurant_test`.

### Unit
- `pricingService`: line totals, quantity × unit price + modifiers, percent/amount discounts, VAT inclusive vs exclusive, service charge, rounding to centavo, never negative totals.
- Availability overlap: `[start,end)` semantics, buffer, boundary cases (end == next start is **not** a conflict), multi-table party.
- Unit conversion: g↔kg, ml↔L, count; incompatible types rejected.
- Permission resolver: each role × route expected allow/deny (table-driven from §4).
- Status machines: reservation transitions, order transitions.

### Integration (real MySQL test DB, transactions rolled back per test)
- Two concurrent reservation creations for the same table/time → exactly one succeeds.
- Same reservation status transition with stale state → 409, no history row.
- Payment + deduction: two parallel `pay` calls → one payment set, one deduction, `inventoryState='deducted'`.
- Deduction with insufficient stock → rollback, no partial movements, order unchanged.
- Refund → exactly one restoration per reference; second attempt is a no-op.
- Paid order with a missing recipe → order paid, item flagged `missing`, exception listed, no invented deduction.
- Cashier without employee record → 403 on POS; with no open shift → redirected to open-shift.
- Attendance duplicate insert → unique violation handled as validation error.
- RBAC: every protected route hit with a lower role → 403 (parametrized).
- Receipt reprint increments `reprintCount`, writes audit, does not alter payload.

### Manual acceptance (per phase)
1. Happy path as each role.
2. Permission denial path.
3. Validation failure path (empty, wrong type, over-long).
4. Concurrency spot-check (two browser tabs).
5. Print preview for reservation sheet and receipt.
6. Offline load of the shell (Tailwind unavailable) — content readable.

**Definition of done per module:** routes guarded, validation server-side, audit on sensitive writes, empty/loading/error states, no hardcoded prices, seed data labelled, tests for the invariants it owns.

---

## 8. Requirement traceability

| Brief section | Where satisfied |
|---|---|
| §4 Reservation management | doc 02 §6, doc 03 §5.2, routes §3 (Reservations) |
| §4 Reservation↔POS | doc 02 §7 (`Orders.reservationId`), §5.1 integration contract |
| §5 HR | doc 02 §5, doc 03 §5.5 |
| §5 HR↔POS | `CashierShifts`, `Orders.cashierShiftId`, §5.2 contract |
| §5 HR↔Admin | `Users.employeeId`, `AuditLogs`, §5.3 contract, §6 security |
| §6 POS | doc 02 §7, doc 03 §5.3, routes §3 (POS) |
| §7 Inventory | doc 02 §8, doc 03 §5.4 |
| §7 POS↔Inventory (mandatory) | doc 02 §11 (deduction protocol, idempotency, restoration, missing recipes, transactions) |
| §8 Host/Admin dashboard & roles | doc 02 §4, doc 03 §5.1, §5.6, §4 permission matrix |
| §9 Database architecture | doc 02 + `schema.proposed.sql` |
| §10 UI/UX redesign | doc 03 |
| Branding & no-invention rules | doc 03 §1 |
| Backend-enforced permissions | §4 matrix + §6 controls, `requirePermission` on every route |

---

## 9. Risks & mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Scope is very large for one delivery | Half-built modules | Strict phase gating; each phase independently demoable |
| Brief says no dependencies/DB changes yet | Cannot start coding/verifying | Phase 1 delivered as documentation; await go-ahead for P1 |
| `express-session` MemoryStore | Lost logins, no horizontal scaling | Persistent store in P1 (needs one dependency) |
| Tailwind CDN | Offline grading shows unstyled pages | Vendor a built stylesheet; semantic fallback CSS |
| No payment gateway | Could be misread as "payments work" | Payments are explicitly *recorded*; UI + docs state no authorization occurs |
| PH discount/VAT rules change | Wrong statutory discounts | Configurable rules; open decision #4 — implement only when confirmed |
| Receipt hardware | Thermal printer integration undefined | Browser print stylesheet now; hardware later if requested |
| Concurrency bugs in stock | Wrong inventory, lost sales | Row locks in fixed order + DB idempotency keys + concurrency tests |
| Seed data mistaken for official menu | Brand/ethics violation | `SAMPLE` labels in DB, UI chip, seeder comments, docs |

---

## 10. What is needed to start Phase 1

1. **Approval to install dependencies** (`npm install` of the existing `package.json`; plus `dotenv` and a MySQL session store when P1 begins).
2. **Approval to create/migrate the database** (Laragon MySQL), including creating `wildflour_restaurant` if absent, using the new versioned migration runner.
3. **Answers to the open decisions** in `docs/02-database-architecture.md` §14 — above all: deduction trigger, negative stock policy, tax model, and whether the reservation module is staff-only.
4. Confirmation that the branding approach in `docs/03` (typographic wordmark, no official assets, academic disclaimer) is acceptable.

Until then, no application code, dependency, or database row has been touched.
