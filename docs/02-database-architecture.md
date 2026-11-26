# 02 — Proposed Database Architecture

**Status:** design only. Nothing here has been executed. `docs/schema.proposed.sql` is a reference DDL for review/ERD purposes, not a migration to run.

**Engine:** MySQL 8 (Laragon default) · **ORM:** Sequelize 6 (already a dependency) · **Casing:** `camelCase` model attributes, matching the existing `User` model (`createdAt`/`updatedAt`). Table names pluralized by Sequelize (existing table is `Users`).

---

## 1. Design principles

1. **One database, one application.** All five modules share `users`, RBAC, audit, and settings. No per-module databases, no duplicated guest/customer tables.
2. **Money and quantities are `DECIMAL`, never `FLOAT`.** Money `DECIMAL(12,2)`; stock quantities `DECIMAL(14,3)`; unit costs `DECIMAL(12,4)`.
3. **History is append-only where money or stock is involved.** `stock_movements`, `payments`, `audit_logs`, `reservation_status_history` are never `UPDATE`d to rewrite history; corrections are new rows.
4. **Denormalized snapshots at the transaction boundary.** `order_items` and `receipts` store the item name and unit price *as sold*, so later menu edits never rewrite past sales.
5. **Idempotency is enforced by the database,** not only by controllers (`UNIQUE(order_item_id, type, reference_id)` on stock movements).
6. **Soft-fail, never invent data.** Nullable FKs for optional links (`reservation_id` on an order), explicit `recipeMissing` flags when a menu item has no recipe. No default ingredient quantities.
7. **FKs `ON DELETE RESTRICT` for financial/stock parents**, `ON DELETE CASCADE` only for pure child rows (order items, reservation tables, role permissions). No cascade that can silently erase a sale.

---

## 2. Type & naming conventions

| Concern | Rule |
|---|---|
| Primary keys | `INT UNSIGNED AUTO_INCREMENT` (`id`) |
| Public identifiers | human codes: `employeeNo`, `orderNo`, `reservationCode`, `receiptNo`, `adjustmentNo`, `countNo` — each `UNIQUE` |
| FK columns | `<entity>Id`; indexed automatically by the FK |
| Enums | MySQL `ENUM` for closed status sets (Sequelize `DataTypes.ENUM`); future values require migration — deliberate |
| Timestamps | Sequelize `createdAt` / `updatedAt` on every mutable table |
| Money | `DECIMAL(12,2)`; rates `DECIMAL(6,4)`; tax stored as rate, not a boolean |
| JSON | `beforeState`/`afterState` on audit; `payload` on receipts — `JSON` type |
| Deletion | Master data that has history is deactivated (`isActive`), not deleted |
| Charset | `utf8mb4` / `utf8mb4_unicode_ci` (₱ sign, accented names, names with ñ) |
| Timezone | Store UTC `DATETIME`; render in `Asia/Manila` (configurable in settings) |

---

## 3. Entity-relationship overview

```mermaid
erDiagram
  ROLES ||--o{ USERS : grants
  ROLES ||--o{ ROLE_PERMISSIONS : has
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : has
  DEPARTMENTS ||--o{ POSITIONS : contains
  DEPARTMENTS ||--o{ EMPLOYEES : staffs
  POSITIONS ||--o{ EMPLOYEES : defines
  EMPLOYEES ||--o| USERS : "has account"
  EMPLOYEES ||--o{ ATTENDANCE : logs
  EMPLOYEES ||--o{ SHIFTS : scheduled
  EMPLOYEES ||--o{ LEAVE_REQUESTS : files
  LEAVE_TYPES ||--o{ LEAVE_REQUESTS : classifies
  EMPLOYEES ||--o{ CASHIER_SHIFTS : operates
  USERS ||--o{ CASHIER_SHIFTS : opens

  GUESTS ||--o{ RESERVATIONS : books
  RESERVATIONS ||--o{ RESERVATION_TABLES : holds
  TABLES ||--o{ RESERVATION_TABLES : assigned
  RESERVATIONS ||--o{ RESERVATION_STATUS_HISTORY : tracks
  RESERVATIONS ||--o{ ORDERS : "dine-in link"
  TABLES ||--o{ ORDERS : serves

  MENU_CATEGORIES ||--o{ MENU_ITEMS : groups
  MENU_ITEMS ||--o{ ORDER_ITEMS : sold_as
  MENU_ITEMS ||--o{ RECIPES : "consumes"
  INGREDIENTS ||--o{ RECIPES : used_in
  INGREDIENTS ||--o{ STOCK_MOVEMENTS : ledger
  UNITS ||--o{ INGREDIENTS : measures

  ORDERS ||--o{ ORDER_ITEMS : contains
  ORDER_ITEMS ||--o{ ORDER_ITEM_MODIFIERS : customized
  ORDERS ||--o{ PAYMENTS : settled_by
  PAYMENTS ||--o{ REFUNDS : reversed_by
  ORDERS ||--o| RECEIPTS : emits
  ORDERS ||--o{ STOCK_MOVEMENTS : causes
  CASHIER_SHIFTS ||--o{ ORDERS : rings

  SUPPLIERS ||--o{ STOCK_RECEIPTS : delivers
  STOCK_RECEIPTS ||--o{ STOCK_RECEIPT_ITEMS : lists
  INGREDIENTS ||--o{ STOCK_RECEIPT_ITEMS : received
  SUPPLIERS ||--o{ SUPPLIER_INGREDIENTS : supplies
  INVENTORY_COUNTS ||--o{ INVENTORY_COUNT_ITEMS : counts
  INGREDIENTS ||--o{ INVENTORY_COUNT_ITEMS : counted
  USERS ||--o{ AUDIT_LOGS : performs
```

---

## 4. Domain A — Authentication, roles, permissions

### `roles`
| Column | Type | Constraints |
|---|---|---|
| id | INT UNSIGNED | PK |
| name | VARCHAR(60) | NOT NULL, UNIQUE — `Host`, `Cashier`, `Inventory Staff`, `HR Staff`, `Manager`, `Administrator` |
| slug | VARCHAR(60) | NOT NULL, UNIQUE — `host`, `cashier`, … |
| description | VARCHAR(255) | NULL |
| isSystem | BOOLEAN | NOT NULL default true — system roles cannot be deleted |
| createdAt / updatedAt | DATETIME | |

### `permissions`
| Column | Type | Constraints |
|---|---|---|
| id | INT UNSIGNED | PK |
| slug | VARCHAR(80) | NOT NULL, UNIQUE — e.g. `pos.void`, `inventory.adjust` |
| module | VARCHAR(40) | NOT NULL — `reservations`, `pos`, `inventory`, `hr`, `admin` |
| action | VARCHAR(40) | NOT NULL — `view`, `create`, `update`, `delete`, `approve` |
| description | VARCHAR(255) | NULL |

Index: `(module)`.

### `role_permissions`
| Column | Type | Constraints |
|---|---|---|
| roleId | INT UNSIGNED | PK(part), FK → roles.id, ON DELETE CASCADE |
| permissionId | INT UNSIGNED | PK(part), FK → permissions.id, ON DELETE CASCADE |

Composite PK `(roleId, permissionId)` prevents duplicates.

### `users`
| Column | Type | Constraints |
|---|---|---|
| id | INT UNSIGNED | PK |
| name | VARCHAR(120) | NOT NULL |
| email | VARCHAR(190) | NOT NULL, **UNIQUE** (190 for utf8mb4 index limits) |
| password | VARCHAR(255) | NOT NULL — bcrypt hash (cost 12) |
| roleId | INT UNSIGNED | NOT NULL, FK → roles.id, ON DELETE RESTRICT |
| employeeId | INT UNSIGNED | NULL, **UNIQUE**, FK → employees.id, ON DELETE SET NULL |
| isActive | BOOLEAN | NOT NULL default true |
| lastLoginAt | DATETIME | NULL |
| failedLoginCount | TINYINT UNSIGNED | NOT NULL default 0 |
| lockedUntil | DATETIME | NULL |
| passwordChangedAt | DATETIME | NULL |
| createdAt / updatedAt | DATETIME | |

Indexes: `(roleId)`, `(isActive)`. Employee link is unique so one employee has at most one login.

> **Existing-schema delta:** current `Users` has only `id, name, email, password, createdAt, updatedAt`. Migration adds `roleId`, `employeeId`, `isActive`, `lastLoginAt`, `failedLoginCount`, `lockedUntil`, `passwordChangedAt`, makes `email` unique, and backfills `roleId` to Administrator for pre-existing rows (explicit, logged step).

**Deactivation rules:** `isActive = false` blocks login at `requireAuth`; it does *not* delete the user, preserving audit trail and order history.

---

## 5. Domain B — Human Resources

### `departments`
`id`, `name` VARCHAR(80) UNIQUE, `code` VARCHAR(20) UNIQUE, `description` TEXT NULL, timestamps.
Seeds: Kitchen, Front of House, Bakery, Bar, Administration, Inventory.

### `positions`
`id`, `title` VARCHAR(80), `departmentId` FK → departments (RESTRICT), `description` TEXT NULL, `employmentType` ENUM(`full_time`,`part_time`,`contract`,`intern`), `isActive`, timestamps. Unique `(title, departmentId)`.

### `employees`
| Column | Type | Constraints |
|---|---|---|
| id | INT UNSIGNED | PK |
| employeeNo | VARCHAR(20) | NOT NULL, UNIQUE — e.g. `WF-2026-0001` |
| firstName, lastName | VARCHAR(80) | NOT NULL |
| middleName | VARCHAR(80) | NULL |
| birthDate | DATE | NULL |
| gender | ENUM(`male`,`female`,`other`,`prefer_not_to_say`) | NULL |
| phone | VARCHAR(30) | NULL |
| email | VARCHAR(190) | NULL, UNIQUE |
| address | VARCHAR(255) | NULL |
| emergencyContactName | VARCHAR(120) | NULL |
| emergencyContactPhone | VARCHAR(30) | NULL |
| departmentId | INT UNSIGNED | NOT NULL, FK RESTRICT |
| positionId | INT UNSIGNED | NOT NULL, FK RESTRICT |
| employmentStatus | ENUM(`active`,`probationary`,`on_leave`,`suspended`,`separated`) | NOT NULL default `active` |
| hireDate | DATE | NOT NULL |
| separationDate | DATE | NULL |
| dailyRate | DECIMAL(12,2) | NULL |
| hourlyRate | DECIMAL(12,2) | NULL |
| sssNo, tinNo, philhealthNo, pagibigNo | VARCHAR(30) | NULL — **confidential** |
| notes | TEXT | NULL |
| createdAt / updatedAt | DATETIME | |

Indexes: `(departmentId)`, `(positionId)`, `(employmentStatus)`, `(lastName, firstName)`.

**Confidentiality:** `sssNo`, `tinNo`, `philhealthNo`, `pagibigNo`, `dailyRate`, `hourlyRate`, `birthDate`, `address` are returned only to callers holding `hr.sensitive.view`. HR list endpoints select an explicit column whitelist and never `SELECT *`.

### `attendance`
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| employeeId | INT UNSIGNED | FK CASCADE |
| workDate | DATE | NOT NULL |
| timeIn | DATETIME | NULL |
| timeOut | DATETIME | NULL |
| hoursWorked | DECIMAL(6,2) | NULL (derived, stored for reporting) |
| status | ENUM(`present`,`late`,`absent`,`on_leave`,`holiday`,`rest_day`) | NOT NULL |
| source | ENUM(`manual`,`biometric`,`pos_shift`) | NOT NULL default `manual` |
| notes | VARCHAR(255) | NULL |
| timestamps | | |

**UNIQUE `(employeeId, workDate)`** — one attendance record per employee per day. Late minutes computed against the employee's `shifts` or settings grace period.

### `shifts` (scheduling)
`id`, `employeeId` FK CASCADE, `shiftDate` DATE, `startTime` TIME, `endTime` TIME, `station` VARCHAR(60) NULL (Front, Kitchen, Bar, Bakery), `status` ENUM(`scheduled`,`completed`,`absent`,`no_show`,`cancelled`), `createdBy` FK users SET NULL, `notes`, timestamps. Index `(shiftDate, status)`, `(employeeId, shiftDate)`. Guard: `endTime > startTime`.

### `leave_types`
`id`, `name` VARCHAR(60) UNIQUE (`Vacation`, `Sick`, `Emergency`, `Unpaid`, `Maternity`, `Paternity`), `isPaid` BOOLEAN, `defaultDays` DECIMAL(5,1) NULL, `requiresDocument` BOOLEAN.

### `leave_requests`
`id`, `employeeId` FK CASCADE, `leaveTypeId` FK RESTRICT, `startDate` DATE, `endDate` DATE, `daysCount` DECIMAL(5,1), `reason` TEXT, `status` ENUM(`pending`,`approved`,`rejected`,`cancelled`), `reviewedBy` FK users SET NULL, `reviewedAt` DATETIME NULL, `reviewNotes` VARCHAR(255) NULL, timestamps. Index `(status, startDate)`, `(employeeId)`.

Invariant: `endDate >= startDate`; approved requests cannot overlap for the same employee (checked in a transaction before approval).

### `cashier_shifts` (POS drawer sessions — HR↔POS bridge)
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| employeeId | INT UNSIGNED | NOT NULL, FK RESTRICT |
| userId | INT UNSIGNED | NOT NULL, FK RESTRICT |
| terminal | VARCHAR(40) | NOT NULL — e.g. `POS-1` |
| status | ENUM(`open`,`closed`,`reconciled`) | NOT NULL default `open` |
| openedAt | DATETIME | NOT NULL |
| closedAt | DATETIME | NULL |
| openingFloat | DECIMAL(12,2) | NOT NULL default 0 |
| closingCount | DECIMAL(12,2) | NULL |
| expectedCash | DECIMAL(12,2) | NULL |
| variance | DECIMAL(12,2) | NULL |
| notes | VARCHAR(255) | NULL |
| timestamps | | |

**UNIQUE `(userId, status)` is not usable** (MySQL nullability of enums aside); instead partial uniqueness is enforced by a `UNIQUE (userId, terminal, closedAt)`-style trick or a service-level check inside a transaction. Chosen approach: a `activeShiftKey` generated column (`userId` when open, `NULL` when closed) with a unique index — guarantees **one open shift per user per terminal** at DB level.

**Cashier authorization rule:** opening a shift requires `pos.operate`, an `employees` row with `employmentStatus = active`, and `users.isActive = true`. Enforced server-side in `openShift`.

---

## 6. Domain C — Guests, tables, reservations

### `guests`
`id`, `firstName`, `lastName`, `email` VARCHAR(190) NULL, `phone` VARCHAR(30) NULL, `notes` TEXT NULL, `marketingOptIn` BOOLEAN default false, `isBlacklisted` BOOLEAN default false, `userId` FK users NULL (if a guest has a portal account later), timestamps.
Indexes: `(lastName, firstName)`, `(phone)`, `(email)`. Duplicate guard: unique `(email, phone)` is too strict with NULLs — enforce "same phone + same last name" warning in `createReservation` and offer link-to-existing-guest.

### `tables`
`id`, `label` VARCHAR(20) UNIQUE (`T01`, `B04`, `Bar-2`), `capacity` TINYINT UNSIGNED NOT NULL, `minCapacity` TINYINT UNSIGNED default 1, `zone` ENUM(`main_dining`,`bakery_counter`,`bar`,`private`,`terrace`) NOT NULL, `shape` ENUM(`round`,`square`,`rect`,`bar`) default `square`, `isCombinable` BOOLEAN default false, `status` ENUM(`active`,`out_of_service`) default `active`, timestamps.

### `reservations`
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| code | VARCHAR(20) | NOT NULL, UNIQUE — `R-20261125-0007` |
| guestId | INT UNSIGNED | NOT NULL, FK RESTRICT |
| partySize | SMALLINT UNSIGNED | NOT NULL, CHECK > 0 |
| reservationDate | DATE | NOT NULL |
| startTime | TIME | NOT NULL |
| endTime | TIME | NOT NULL (derived from slot + duration, stored) |
| durationMinutes | SMALLINT UNSIGNED | default 90 |
| status | ENUM(`pending`,`confirmed`,`seated`,`completed`,`cancelled`,`no_show`) | NOT NULL default `pending` |
| source | ENUM(`phone`,`walk_in`,`website`,`host`,`email`) | NOT NULL default `host` |
| tablePreference | VARCHAR(120) | NULL |
| specialRequests | TEXT | NULL |
| internalNotes | TEXT | NULL |
| createdBy | FK users SET NULL | NULL |
| confirmedAt, seatedAt, completedAt, cancelledAt | DATETIME | NULL |
| cancellationReason | VARCHAR(255) | NULL |
| timestamps | | |

Indexes: `(reservationDate, status)`, `(guestId)`, `(startTime)`, `(code)`.

### `reservation_tables`
`reservationId` FK CASCADE + `tableId` FK RESTRICT, composite PK; index `(tableId)`.
Why a join table: party sizes above a table's capacity may be seated across combined tables; multi-table bookings must be atomic.

### `reservation_status_history`
`id`, `reservationId` FK CASCADE, `fromStatus` ENUM NULL, `toStatus` ENUM NOT NULL, `changedBy` FK users SET NULL, `reason` VARCHAR(255) NULL, `createdAt`. Index `(reservationId, createdAt)`.

**Allowed status transitions** (enforced in `reservationService.transition`):

```
pending   → confirmed | cancelled | no_show
confirmed → seated | cancelled | no_show
seated    → completed | cancelled
completed → (terminal)
cancelled → (terminal)
no_show   → (terminal)
```

Any other transition is rejected with `409`.

### Conflict prevention (double-booking)

Rule: a table cannot be held by two *active* reservations whose time windows overlap on the same date. Active statuses: `pending`, `confirmed`, `seated`.

Application algorithm (inside one transaction):

```
BEGIN
  SELECT id FROM tables WHERE id IN (:tableIds) FOR UPDATE   -- lock the physical tables
  SELECT rt.tableId, r.code, r.startTime, r.endTime
    FROM reservation_tables rt JOIN reservations r ON r.id = rt.reservationId
   WHERE rt.tableId IN (:tableIds)
     AND r.reservationDate = :date
     AND r.status IN ('pending','confirmed','seated')
  -- reject if any existing window overlaps [newStart, newEnd) on the same date
  INSERT reservations ... ; INSERT reservation_tables ...
COMMIT
```

- Row locks on `tables` serialise concurrent attempts for the same table, so two hosts cannot both pass the check.
- Overlap test: `newStart < existingEnd AND existingStart < newEnd`.
- Buffer: settings `reservation_turnoverBuffer` (default 15 min) is added to `endTime` when checking overlaps.
- Party-size guard: sum of `capacity` of assigned tables must be `>= partySize`; warn if `< partySize * 1.2` capacity efficiency is poor.
- Editing/cancelling a reservation re-runs the same check excluding its own id.
- Optional hardening (if fixed seating slots are adopted): `reservation_slots(tableId, slotStart, reservationId UNIQUE)` gives a hard DB-level exclusion. Documented as an option; the transaction approach is the default because it supports arbitrary durations.

---

## 7. Domain D — Menu and Point of Sale

### `menu_categories`
`id`, `name` VARCHAR(80), `slug` VARCHAR(80) UNIQUE, `description` TEXT NULL, `imagePath` VARCHAR(255) NULL, `sortOrder` SMALLINT default 0, `isActive` BOOLEAN default true, timestamps.
Seeds (clearly labelled sample data): Breakfast, Bakery, Pastries, Sandwiches, Mains, Rice Bowls, Salads, Coffee & Tea, Cold Drinks, Desserts.

### `menu_items`
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| sku | VARCHAR(40) | NOT NULL, UNIQUE |
| name | VARCHAR(120) | NOT NULL |
| categoryId | FK RESTRICT | NOT NULL |
| description | TEXT | NULL |
| basePrice | DECIMAL(12,2) | NOT NULL, CHECK >= 0 |
| costPrice | DECIMAL(12,2) | NULL |
| imagePath | VARCHAR(255) | NULL |
| isAvailable | BOOLEAN | default true (86'd toggle) |
| isActive | BOOLEAN | default true |
| isTaxable | BOOLEAN | default true |
| taxRateId | FK tax_rates SET NULL | NULL |
| kitchenSection | ENUM(`kitchen`,`bakery`,`bar`,`none`) | default `kitchen` |
| sortOrder | SMALLINT | default 0 |
| timestamps | | |

Indexes: `(categoryId, sortOrder)`, `(name)`, `(isActive, isAvailable)`.

> All prices come from `basePrice`; the UI never hardcodes a price. Publicly reported Wildflour prices are **not** seeded as fact — the seed data is explicitly `SAMPLE`.

### `tax_rates`
`id`, `name` VARCHAR(60), `rate` DECIMAL(6,4) (e.g. `0.1200`), `isInclusive` BOOLEAN, `isDefault` BOOLEAN, `effectiveFrom` DATE, `isActive` BOOLEAN, timestamps.
Only one `isDefault = true`; enforced in `settingsService`/seeder.

### `modifier_groups` / `modifier_options` / `menu_item_modifier_groups`
- `modifier_groups`: `id`, `name` (`Milk Choice`, `Add-ons`, `Egg Style`), `selectionType` ENUM(`single`,`multiple`), `minSelect` TINYINT default 0, `maxSelect` TINYINT default 1, `isRequired` BOOLEAN.
- `modifier_options`: `id`, `groupId` FK CASCADE, `name`, `priceDelta` DECIMAL(12,2) default 0 (may be negative), `isActive`.
- `menu_item_modifier_groups`: `menuItemId` + `modifierGroupId` composite PK, `sortOrder`.
- `order_item_modifiers`: `id`, `orderItemId` FK CASCADE, `modifierOptionId` FK RESTRICT, `nameSnapshot`, `priceDelta` snapshot, `quantity`.

Validation: selected options must belong to groups linked to the item; count within `[minSelect, maxSelect]`; price delta added to the line.

### `discounts`
`id`, `name`, `code` VARCHAR(40) NULL UNIQUE, `type` ENUM(`percent`,`amount`), `value` DECIMAL(12,2), `appliesTo` ENUM(`order`,`item`), `requiresApproval` BOOLEAN default false, `validFrom` DATE NULL, `validTo` DATE NULL, `isActive`, timestamps.
Constraint: percent `value <= 100`. Senior/PWD discount per Philippine rules is a *scenario to confirm with the user* (ID capture, VAT exemption handling) — flagged as an open decision, not silently implemented.

### `orders`
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| orderNo | VARCHAR(24) | NOT NULL, UNIQUE — `WF-20261125-0042` |
| orderType | ENUM(`dine_in`,`takeaway`,`delivery`) | NOT NULL |
| status | ENUM(`draft`,`open`,`sent_to_kitchen`,`served`,`completed`,`voided`,`refunded`) | NOT NULL default `open` |
| reservationId | FK reservations SET NULL | NULL — **reservation↔POS link** |
| tableId | FK tables SET NULL | NULL — required when `dine_in` and no reservation |
| guestId | FK guests SET NULL | NULL |
| cashierShiftId | FK cashier_shifts RESTRICT | NOT NULL once opened |
| createdBy | FK users RESTRICT | NOT NULL |
| subtotal | DECIMAL(12,2) | NOT NULL default 0 |
| discountTotal | DECIMAL(12,2) | NOT NULL default 0 |
| taxTotal | DECIMAL(12,2) | NOT NULL default 0 |
| serviceCharge | DECIMAL(12,2) | NOT NULL default 0 |
| grandTotal | DECIMAL(12,2) | NOT NULL default 0 |
| amountTendered | DECIMAL(12,2) | NULL |
| changeDue | DECIMAL(12,2) | NULL |
| paymentStatus | ENUM(`unpaid`,`partial`,`paid`,`refunded`) | NOT NULL default `unpaid` |
| inventoryState | ENUM(`pending`,`deducted`,`restored`,`partial`) | NOT NULL default `pending` |
| specialInstructions | TEXT | NULL |
| openedAt | DATETIME | NOT NULL |
| closedAt | DATETIME | NULL |
| voidReason | VARCHAR(255) | NULL |
| voidedBy | FK users SET NULL | NULL |
| timestamps | | |

Indexes: `(status, createdAt)`, `(cashierShiftId)`, `(reservationId)`, `(tableId)`, `(paymentStatus)`, `(orderNo)`.

**Totals are computed server-side only.** The client sends item ids, quantities, modifiers, and a discount code; the server recomputes every amount from DB prices. Any client-supplied total is ignored.

### `order_items`
`id`, `orderId` FK CASCADE, `menuItemId` FK RESTRICT, `nameSnapshot` VARCHAR(120), `unitPrice` DECIMAL(12,2), `quantity` SMALLINT UNSIGNED (CHECK > 0), `lineDiscount` DECIMAL(12,2) default 0, `lineTax` DECIMAL(12,2) default 0, `lineTotal` DECIMAL(12,2), `specialInstructions` VARCHAR(255) NULL, `status` ENUM(`active`,`voided`) default `active`, `voidReason` VARCHAR(255) NULL, `voidedBy` FK users SET NULL, `recipeStatus` ENUM(`mapped`,`missing`,`not_tracked`) default `mapped`, `createdAt`.
Index `(orderId)`, `(menuItemId)`.
`recipeStatus = missing` is set at add-to-cart time (or at first deduction attempt) so the UI can warn and reports can list unmapped items.

### `payments`
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| orderId | FK RESTRICT | NOT NULL |
| method | ENUM(`cash`,`card_terminal`,`gcash`,`maya`,`bank_transfer`,`gift_card`) | NOT NULL |
| amount | DECIMAL(12,2) | NOT NULL, CHECK > 0 |
| referenceNo | VARCHAR(80) | NULL |
| status | ENUM(`recorded`,`voided`,`refunded`) | NOT NULL default `recorded` |
| receivedBy | FK users RESTRICT | NOT NULL |
| paidAt | DATETIME | NOT NULL |
| notes | VARCHAR(255) | NULL |
| createdAt | | |

Index `(orderId)`, `(paidAt)`.

> **Honesty constraint:** this table records payments *tendered at the counter* (cash, terminal reference, e-wallet reference). The system performs **no** card/e-wallet authorization. No gateway is installed or simulated. UI wording: "Payment recorded", never "Payment processed by provider". If a real gateway is later required, it needs its own provider decision and webhook reconciliation.

### `refunds`
`id`, `paymentId` FK RESTRICT, `orderId` FK RESTRICT, `amount` DECIMAL(12,2), `reason` TEXT, `status` ENUM(`pending`,`approved`,`completed`,`rejected`), `requestedBy` FK users, `approvedBy` FK users SET NULL, `approvedAt`, `completedAt`, timestamps.
Requires `pos.refund` **and** manager approval when `amount > settings.refundApprovalThreshold`.

### `receipts`
`id`, `orderId` UNIQUE FK RESTRICT, `receiptNo` VARCHAR(30) UNIQUE, `issuedAt`, `issuedBy` FK users, `payload` JSON (immutable snapshot: items, modifiers, totals, tax breakdown, cashier, table, reservation code), `reprintCount` SMALLINT default 0, `createdAt`.
Receipts are immutable; reprinting increments `reprintCount` and writes an audit entry.

---

## 8. Domain E — Inventory

### `units`
`id`, `name` (`Gram`, `Kilogram`, `Milliliter`, `Liter`, `Piece`), `abbreviation` UNIQUE (`g`,`kg`,`ml`,`L`,`pc`), `type` ENUM(`weight`,`volume`,`count`), `baseFactor` DECIMAL(14,6) (to base unit: g/ml/pc).

### `ingredients`
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| sku | VARCHAR(40) | UNIQUE NOT NULL |
| name | VARCHAR(120) | NOT NULL, UNIQUE together with unit |
| category | ENUM(`produce`,`dairy`,`flour_grains`,`meat_seafood`,`bakery`,`beverage`,`packaging`,`cleaning`,`other`) | NOT NULL |
| unitId | FK units RESTRICT | NOT NULL |
| currentStock | DECIMAL(14,3) | NOT NULL default 0 |
| reorderLevel | DECIMAL(14,3) | NOT NULL default 0 |
| reorderQuantity | DECIMAL(14,3) | NULL |
| unitCost | DECIMAL(12,4) | NULL |
| isTracked | BOOLEAN | default true |
| isActive | BOOLEAN | default true |
| timestamps | | |

Indexes: `(category)`, `(name)`, `(currentStock, reorderLevel)`.
`currentStock` is a **cache**; `stock_movements` is the ledger of record. Every mutation writes both inside one transaction.

### `suppliers`
`id`, `name` VARCHAR(160) UNIQUE, `contactPerson`, `phone`, `email`, `address`, `paymentTerms` VARCHAR(80) NULL, `leadTimeDays` TINYINT NULL, `isActive`, `notes`, timestamps.

### `supplier_ingredients`
`supplierId` + `ingredientId` composite PK, `supplierSku`, `lastUnitCost` DECIMAL(12,4), `isPreferred` BOOLEAN, timestamps.

### `recipes`
| Column | Type | Constraints |
|---|---|---|
| id | PK | |
| menuItemId | FK CASCADE | NOT NULL |
| ingredientId | FK RESTRICT | NOT NULL |
| quantity | DECIMAL(14,3) | NOT NULL, CHECK > 0 |
| unitId | FK units RESTRICT | NOT NULL — may differ from stock unit; conversion required |
| yieldNote | VARCHAR(120) | NULL (e.g. "per 1 serving") |
| isOptional | BOOLEAN | default false |
| timestamps | | |

**UNIQUE `(menuItemId, ingredientId)`** — one mapping per ingredient per item; prevents double-counting. Ingredient quantities are **entered by the user**; the system never invents them. Items without recipe rows are `recipeStatus = 'missing'` and are surfaced in an "Unmapped menu items" report.

Unit conversion: if `recipes.unitId` differs from `ingredients.unitId`, convert through `units.type` + `baseFactor`; if types differ (e.g. count vs weight) reject the mapping with a validation error rather than guessing.

### `stock_receipts` (stock receiving / purchase records)
`id`, `receiptNo` UNIQUE, `supplierId` FK RESTRICT, `invoiceNo` VARCHAR(80) NULL, `receivedBy` FK users RESTRICT, `receivedAt` DATETIME, `totalCost` DECIMAL(12,2), `status` ENUM(`draft`,`posted`,`voided`), `notes`, timestamps.
`stock_receipt_items`: `id`, `stockReceiptId` FK CASCADE, `ingredientId` FK RESTRICT, `quantity` DECIMAL(14,3), `unitCost` DECIMAL(12,4), `lineTotal` DECIMAL(12,2).

Posting a receipt (status `draft → posted`) writes `stock_movements` rows and increments `currentStock`, in one transaction. Voiding a posted receipt creates reversing movements (never deletes).

### `stock_movements` — the inventory ledger
| Column | Type | Constraints |
|---|---|---|
| id | BIGINT UNSIGNED | PK |
| ingredientId | FK RESTRICT | NOT NULL |
| type | ENUM(`receipt`,`sale_deduction`,`sale_restoration`,`adjustment`,`waste`,`count_correction`,`opening`) | NOT NULL |
| quantityChange | DECIMAL(14,3) | NOT NULL (signed; + in, − out) |
| balanceAfter | DECIMAL(14,3) | NOT NULL |
| unitCost | DECIMAL(12,4) | NULL (cost at time of movement) |
| referenceType | ENUM(`order`,`order_item`,`stock_receipt`,`adjustment`,`waste_log`,`inventory_count`,`manual`) | NOT NULL |
| referenceId | INT UNSIGNED | NOT NULL |
| orderId | FK orders SET NULL | NULL |
| orderItemId | FK order_items SET NULL | NULL |
| performedBy | FK users SET NULL | NOT NULL |
| notes | VARCHAR(255) | NULL |
| createdAt | DATETIME | NOT NULL |

Indexes: `(ingredientId, createdAt)`, `(orderId)`, `(referenceType, referenceId)`, **`UNIQUE (orderItemId, type, referenceId)`** — the idempotency guarantee.

### Supporting inventory documents
- `stock_adjustments`: `id`, `adjustmentNo` UNIQUE, `reason` ENUM(`damage`,`expiry`,`theft`,`correction`,`recount`,`other`), `status` ENUM(`draft`,`approved`,`posted`,`voided`), `requestedBy`, `approvedBy`, `approvedAt`, `notes`, timestamps. `stock_adjustment_items`: `adjustmentId`, `ingredientId`, `quantityDelta`, `notes`.
- `waste_logs`: `id`, `wasteNo` UNIQUE, `ingredientId` FK RESTRICT, `quantity` DECIMAL(14,3) CHECK > 0, `reason` ENUM(`spoilage`,`expired`,`breakage`,`prep_error`,`other`), `costImpact` DECIMAL(12,2), `recordedBy`, `recordedAt`, `notes`. Posting writes a `waste` movement.
- `inventory_counts`: `id`, `countNo` UNIQUE, `status` ENUM(`draft`,`finalized`,`voided`), `countedBy`, `countedAt`, `notes`, timestamps.
  `inventory_count_items`: `id`, `inventoryCountId` FK CASCADE, `ingredientId` FK RESTRICT, `systemQty`, `countedQty`, `variance` (generated: counted − system).
  Finalizing writes `count_correction` movements for every non-zero variance and sets `currentStock = countedQty`.

**Low-stock alert** is a query, not a table: `WHERE isTracked = 1 AND isActive = 1 AND currentStock <= reorderLevel`. `reorderLevel` is per ingredient, set by Inventory Staff; defaults are `0` until configured (no invented thresholds).

---

## 9. Domain F — Audit and settings

### `audit_logs`
| Column | Type | Constraints |
|---|---|---|
| id | BIGINT UNSIGNED | PK |
| userId | FK users SET NULL | NULL (system actions) |
| action | VARCHAR(60) | NOT NULL — `create`,`update`,`delete`,`void`,`approve`,`login`,`login_failed`,`export` |
| module | VARCHAR(40) | NOT NULL |
| entityType | VARCHAR(60) | NOT NULL |
| entityId | INT UNSIGNED | NULL |
| beforeState | JSON | NULL |
| afterState | JSON | NULL |
| ipAddress | VARCHAR(45) | NULL |
| userAgent | VARCHAR(255) | NULL |
| createdAt | DATETIME | NOT NULL |

Indexes: `(entityType, entityId)`, `(userId, createdAt)`, `(module, createdAt)`.
Writes are append-only (`INSERT` only); no update/delete endpoints. Sensitive values (password hashes, tax IDs) are redacted before serialisation.

### `settings`
`key` VARCHAR(80) PK, `value` TEXT, `type` ENUM(`string`,`integer`,`decimal`,`boolean`,`json`), `group` VARCHAR(40), `label` VARCHAR(120), `updatedBy` FK users SET NULL, timestamps.
Seeded keys: `restaurant.name`, `restaurant.address`, `restaurant.phone`, `restaurant.email`, `restaurant.currency` (`PHP`), `restaurant.timezone` (`Asia/Manila`), `pos.serviceChargeRate`, `pos.taxRateId`, `pos.receiptFooter`, `pos.refundApprovalThreshold`, `inventory.deductionTrigger` (`paid` | `completed`), `inventory.allowNegativeStock` (`false`), `reservation.turnoverBuffer`, `reservation.defaultDuration`, `reservation.maxPartySize`.

### `opening_hours`
`id`, `dayOfWeek` TINYINT (0–6) UNIQUE, `openTime` TIME NULL, `closeTime` TIME NULL, `isClosed` BOOLEAN, `note` VARCHAR(120).

---

## 10. Business invariants (enforced server-side + DB where possible)

| ID | Invariant | Enforcement |
|---|---|---|
| INV-01 | No table double-booked for overlapping active reservations | Transaction + `SELECT … FOR UPDATE` on tables (§6) |
| INV-02 | `partySize > 0` and `partySize <= sum(assigned capacity)` | CHECK + service validation |
| INV-03 | Reservation status follows the allowed transition graph | `reservationService.transition` → 409 otherwise |
| INV-04 | Order totals equal recomputed sum of DB prices | Server recompute; ignore client totals |
| INV-05 | A paid order cannot be edited except by void/refund flow | `orderService` guard on status |
| INV-06 | Cashier must be an active employee with a linked active user and an open shift | `requirePosAccess` + `openShift` checks |
| INV-07 | Stock is deducted exactly once per order item | `UNIQUE(orderItemId, type, referenceId)` + `orders.inventoryState` lock |
| INV-08 | No stock deduction without a recipe mapping — item is flagged instead | `recipeStatus = 'missing'` + report |
| INV-09 | Voids/refunds restore stock only through the authorized path, once | `sale_restoration` movement with refund reference |
| INV-10 | Stock never goes negative unless `inventory.allowNegativeStock = true` | Transactional check inside deduction |
| INV-11 | One attendance row per employee per day | UNIQUE `(employeeId, workDate)` |
| INV-12 | One open cashier shift per user per terminal | Generated-column unique index |
| INV-13 | Missing permissions deny the request server-side | `requirePermission` middleware, 403 page |
| INV-14 | Every sensitive mutation writes an audit row | `audit()` called in same transaction |
| INV-15 | Payment recording never claims gateway authorization | Payments are `recorded`; UI copy + docs |
| INV-16 | Receipts are immutable; reprint is counted and audited | No update path on `receipts` |

---

## 11. POS ↔ Inventory deduction protocol (mandatory integration)

**Trigger:** configurable — `inventory.deductionTrigger` = `paid` (default, on order reaching `paymentStatus = 'paid'`) or `completed` (on `status = 'completed'`). Exactly one code path: `inventoryService.consumeForOrder(orderId, trigger)`.

### 11.1 Deduction transaction

```
BEGIN TRANSACTION (SERIALIZABLE not required; row locks suffice)
1. SELECT * FROM orders WHERE id = :orderId FOR UPDATE
   - if order.inventoryState IN ('deducted','partial') → return {status:'already_deducted'}   -- idempotent no-op
   - if order.status IN ('voided','refunded') → return {status:'refused', reason:'inactive_order'}
   - if configured trigger not yet reached → return {status:'not_eligible'}

2. SELECT oi.*, mi.name, mi.id AS menuItemId
     FROM order_items oi JOIN menu_items mi ON mi.id = oi.menuItemId
    WHERE oi.orderId = :orderId AND oi.status = 'active'
    ORDER BY oi.id
   -- deterministic order prevents deadlocks between concurrent orders

3. For each order item:
   a. Load recipes for oi.menuItemId.
      - if none:
          mark oi.recipeStatus = 'missing'
          append warning {orderItemId, menuItemId, reason:'no_recipe'}
          CONTINUE                      -- never invent quantities
   b. For each recipe row:
        - resolve unit: recipes.unitId → ingredients.unitId (reject incompatible types)
        - qty = oi.quantity * recipes.quantity * conversionFactor
        - SELECT * FROM ingredients WHERE id = :ingredientId FOR UPDATE
        - if ingredient.isTracked = false → skip (logged note)
        - if qty > ingredient.currentStock AND allowNegativeStock = false:
             record shortfall, ROLLBACK, return {status:'insufficient_stock', ...}
        - newBalance = currentStock - qty
        - INSERT INTO stock_movements
            (ingredientId, type='sale_deduction', quantityChange=-qty,
             balanceAfter=newBalance, unitCost=ingredient.unitCost,
             referenceType='order_item', referenceId=oi.id,
             orderId=:orderId, orderItemId=oi.id, performedBy=:userId)
          ON DUPLICATE KEY → skip (idempotency)
        - UPDATE ingredients SET currentStock = newBalance WHERE id = :ingredientId

4. UPDATE orders SET inventoryState =
      (any missing recipe ? 'partial' : 'deducted')
   WHERE id = :orderId

5. INSERT audit_logs (action='stock_deduction', module='inventory', ...)
COMMIT
```

On `insufficient_stock`, the whole transaction rolls back — but the order is already paid. Therefore the *payment* step pre-validates availability (`inventoryService.canFulfill(orderId)`), and the deduction step runs **inside the same transaction as the payment recording** when the trigger is `paid`. If deduction is triggered later (`completed`), a failure surfaces as a blocking alert on the order and in "Inventory exceptions", with `inventoryState = 'pending'` and an audit entry. This is a deliberate business decision to be confirmed (see §14).

### 11.2 Restoration (voids, cancellations, refunds)

```
BEGIN
  SELECT * FROM orders WHERE id=:orderId FOR UPDATE
  SELECT * FROM stock_movements WHERE orderId=:orderId AND type='sale_deduction'
  For each deduction movement not yet reversed for this reference:
     INSERT stock_movements(type='sale_restoration', quantityChange = +|qty|,
        referenceType='order_item'|'order', referenceId=:refundId or :voidId,
        orderId, orderItemId, notes='restore:<reason>')
        -- UNIQUE(orderItemId, type, referenceId) prevents double restore
     UPDATE ingredients SET currentStock = currentStock + qty
  UPDATE orders SET inventoryState = 'restored' (or 'partial' for partial refunds)
  INSERT audit_logs(...)
COMMIT
```

Partial refunds restore proportionally to the refunded quantities; each refund has its own `referenceId`, so unique keys permit exactly one restoration per refund line.

### 11.3 Duplicate-deduction prevention, three layers

1. `orders.inventoryState` check under `SELECT … FOR UPDATE` (serialises concurrent calls on the same order).
2. `UNIQUE(orderItemId, type, referenceId)` on `stock_movements` — one `sale_deduction` per order item per reference.
3. `inventoryService` never accepts a `menuItemId` + quantity pair from the client; it always derives from `order_items` + `recipes`.

### 11.4 Missing-recipe reporting
`GET /admin/inventory/exceptions` lists menu items with `recipeStatus='missing'` or no recipe rows, with a "Map recipe" action requiring `recipes.manage`. Dashboard shows a persistent "N menu items not mapped" warning. Nothing is auto-filled.

---

## 12. Concurrency & locking summary

| Operation | Lock |
|---|---|
| Reservation create/edit | `tables` rows `FOR UPDATE` |
| Payment + deduction | `orders` row `FOR UPDATE`, then `ingredients` rows in ascending id order |
| Stock adjustment/receipt posting | `ingredients` rows in ascending id order |
| Inventory count finalize | `ingredients` rows `FOR UPDATE`, `inventory_counts` row |
| Cashier shift open | unique generated-column index + transaction |
| Order void/refund | `orders` row, then payment rows |

Consistent ingredient ordering (ascending id) is what prevents deadlocks between two concurrent sales that share ingredients.

---

## 13. Migration strategy from the current state

1. **P1:** add a small versioned migration runner (`database/migrations/*.js`, a `migrations` ledger table). No `sync({ force: true })` outside tests.
2. **P1:** extend `Users` → `users` semantics (add RBAC columns, unique email) *additively*, preserving the existing `id`/`password` values so current accounts keep working.
3. **P2–P5:** additive per-domain migrations in dependency order: RBAC → HR → guests/tables/reservations → menu/POS → inventory → audit/settings.
4. **Seeders** (idempotent upserts): 6 system roles, permission catalogue, one Administrator account (env-provided password, forced change), departments/positions, units, settings, opening hours, and **clearly labelled SAMPLE** categories/items/ingredients/recipes.
5. **Verification after each migration:** `SHOW CREATE TABLE`, FK checks, and a Jest integration test against a disposable test schema (`wildflour_restaurant_test`), never the dev database.

**Rollback:** each migration provides `down()`; destructive steps (dropping a column) are separated into their own migration and documented.

---

## 14. Open decisions (need the user's confirmation before implementation)

1. **Deduction trigger** — deduct stock at *payment* (safer for cash flow, can block a sale) or at *order completion* (never blocks payment, can reveal shortages after service)? Default recommended: payment, with a pre-payment availability check.
2. **Negative stock policy** — block the sale, or allow with a warning and an exception report? Default recommended: block for tracked ingredients, admin override with audit.
3. **Table assignment model** — fixed seating slots (simple, DB-level conflict guarantees) vs arbitrary durations (flexible, transaction-locked). Default recommended: arbitrary durations + 90 min default + 15 min buffer.
4. **Philippine discounts** — Senior Citizen / PWD (20% + VAT exemption) and service charge treatment. Needs explicit rules; not implemented by assumption.
5. **Tax model** — 12% VAT inclusive (typical PH menu pricing) vs exclusive; single default rate vs per-item rates. Default recommended: inclusive, single configurable rate.
6. **Receipt output** — browser print stylesheet (no dependency) vs thermal printer integration (hardware-dependent, out of scope until requested).
7. **Payment provider** — none. Card/e-wallet entries are recorded references only. A real gateway is a separate, explicit decision.
8. **Guest-facing booking page** — is the reservation module staff-only (recommended for an internal management system), or does it need a public booking form with anti-spam?
9. **Employee compensation data** — include rates (needed for labour-cost reports) or keep HR records non-financial?
