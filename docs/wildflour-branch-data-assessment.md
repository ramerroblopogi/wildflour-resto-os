# Wildflour Resto OS — branch data assessment

**Date:** 27 November 2026
**Status:** assessment only. **No schema change, migration or code change has been made.** Multi-branch support is a proposal awaiting approval.

---

## 1. What the system does today

| Fact | Value | Source |
|---|---|---|
| Configured branch | **BGC, Taguig** | `config/env.js` → `brand.branch`; `settings.branch_name` |
| Branch address | G/F Six/NEO, 4th Avenue corner 26th Street, BGC, Taguig | `settings.branch_address` |
| Branch phone | 8856 7600 | `settings.branch_phone` |
| Branch master table | **none** | 38 application tables, no `branches` |
| Branch column anywhere | **none** | no `branch_id` in any table |
| Menu price model | one `menu_items.price` for the whole system | `menu_items` |
| Stock model | one `inventory_items.quantity_on_hand` for the whole system | `inventory_items` |
| Tables | 12 restaurant tables, one branch's floor | `restaurant_tables` |

The application is therefore a **single-branch system** whose branch happens to be BGC. That is a legitimate design, not a bug — but it must be stated plainly so nobody assumes branch data is being tracked.

---

## 2. Gap matrix

| Capability | Supported | What is missing |
|---|---|---|
| Branch master records | **No** | `branches` table (code, name, address, phone, hours, timezone, active) |
| Branch-specific men**u availability** | **No** | `menu_item_branches(menu_item_id, branch_id, is_available)` |
| Branch-specific **pricing** | **No** | `menu_item_prices(menu_item_id, branch_id, price, effective_from)`; `menu_items.price` can only be a default |
| Branch-specific stock | **No** | `inventory_items` is a global item master *and* a stock balance at once — these must be split |
| Branch-specific opening stock | **No** | No branch key, and no opening-balance classification anywhere |
| Branch-specific stock movements | **No** | `stock_movements` has no `branch_id`; a movement cannot be attributed to a location |
| Branch-specific suppliers | **No** | `suppliers` has no branch scope (some suppliers serve one branch only) |
| Branch-specific reservations/tables | Partial | `restaurant_tables` is implicitly single-branch; no `branch_id` |
| Branch-specific POS | Partial | Orders have no branch; they inherit the single configured branch |
| Branch-specific reports | **No** | Reports aggregate everything into one set of numbers |

---

## 3. Why BGC data must not be reused for other branches

1. **Prices differ by venue.** The group publishes separate BGC and Uptown menu images, which only makes sense if prices or assortments differ. Third-party listings already show the Salcedo lunch and dinner sections disagreeing with each other; assuming uniformity would invent prices for 10 branches.
2. **Stock is physical.** Stock at Greenhills is not stock at BGC. Summing or copying it produces a number that is wrong at both locations.
3. **Opening balances are auditable facts.** An opening balance without a signed count sheet for *that* branch is a fabrication, regardless of how close the estimate is.
4. **Hours and days differ.** Rockwell runs Sun–Thu 07:00–22:00 while BGC runs Mon–Thu 07:00–22:00 with a 06:00 weekend start. Reservation slot generation must follow the branch, not a global setting.
5. **Supplier coverage differs.** A BGC bakery supplier may not deliver to Alabang.

**Rule adopted:** until a branch is explicitly configured with its own approved documents, it does not exist in the system. There is no "copy BGC" shortcut.

---

## 4. Proposed target model (design only)

```
branches
  id, code (UNIQUE), name, address, phone, timezone, opens_at, closes_at, is_active

menu_item_branches            -- availability
  id, menu_item_id, branch_id, is_available,  UNIQUE(menu_item_id, branch_id)

menu_item_prices              -- pricing
  id, menu_item_id, branch_id, price, effective_from,
  UNIQUE(menu_item_id, branch_id, effective_from)

inventory_items               -- item master only (no balance)
  id, sku (UNIQUE), name, unit, category_id, reorder_threshold, unit_cost, ...

stock_balances                -- balance per location
  id, branch_id, inventory_item_id, quantity_on_hand,
  UNIQUE(branch_id, inventory_item_id)

stock_movements
  + branch_id  (NOT NULL after backfill)

suppliers
  + branch_id NULL   -- NULL = supplies all branches

restaurant_tables, pos_orders, reservations, sales
  + branch_id

settings
  branch_name/address/phone → replaced by the active branch record
```

### 4.1 Consequence for unique keys

| Current key | Becomes |
|---|---|
| `inventory_items.sku` UNIQUE | unchanged (item master) — but balance uniqueness moves to (branch, item) |
| `menu_items.sku` UNIQUE | unchanged; price uniqueness moves to (item, branch, effective_from) |
| `stock_movements` (no key) | index on (branch_id, inventory_item_id, created_at) |
| `restaurant_tables.label` UNIQUE | must become (branch_id, label) — two branches can both have "T01" |

That last row is the most dangerous: without it, the second branch cannot even record its floor plan.

### 4.2 Migration impact

| Item | Impact |
|---|---|
| Tables touched | 9 (`branches` new, `menu_item_branches`, `menu_item_prices`, `stock_balances` new; `inventory_items`, `stock_movements`, `suppliers`, `restaurant_tables`, `pos_orders`, `reservations`, `settings` altered) |
| Backfill | create branch "BGC" from `settings`, then set `branch_id` on every existing row to it |
| Data loss risk | **None**, if additive; `quantity_on_hand` is copied into `stock_balances` and only dropped in a later, separate change |
| Application changes | inventory service (balance reads/writes), POS service (branch on order, stock deduction per branch), reservation slotting, reports, settings screen, seeds (`referenceData.js` would gain a branch row) |
| Test impact | `p5-inventory`, `p4-pos-orders`, `p7-reservation-pos`, `p6-admin-reports` all assume one balance per item — every one of them needs branch-aware fixtures |
| Effort | Not a one-file change. This is the largest remaining structural change in the project. |

**This is not something to do while preparing an import.** It is a prerequisite for multi-branch operations, and it must be approved and scheduled as its own change with its own regression run.

---

## 5. Recommended sequencing

1. **Now (single branch):** keep BGC. Record BGC in `settings` (done), and record branch-scoped facts in the templates (`branch` column) even though the schema cannot yet store them. That keeps the data honest and import-ready.
2. **Before a second branch goes live:** migration 009 (`branches` + `branch_id`) and 010 (`menu_item_prices`), then a controlled backfill that creates exactly one branch.
3. **Only then:** per-branch opening stock, per-branch suppliers, per-branch reports.
4. **Never:** duplicating BGC menu prices or stock into new branches by script.

---

## 6. Interim safeguards (no migration needed)

| Risk | Safeguard available today |
|---|---|
| Importing a non-BGC menu price as if it were BGC's | Template requires `branch_scope`; importer rejects rows whose branch scope is not the configured branch |
| Opening stock being flattened across branches | Template requires `branch`; importer rejects any branch other than the configured one, and rejects a second opening balance for the same SKU |
| Stock movements attributed to the wrong location | `stock_movements.reference_type`/`notes` carry a branch reference until `branch_id` exists |
| Users assuming multi-branch support exists | `docs/known-limitations.md` and the branch assessment state it explicitly; the import specification repeats it |

---

## 7. Decision required

| Question | Options |
|---|---|
| Is staging single-branch (BGC) or multi-branch? | Single branch keeps the current schema; multi-branch requires migrations 009–010 before any business data import |
| Which branch is the reference for the first menu import? | BGC (current configuration) — confirm or name another |
| Are suppliers branch-scoped? | Global (simplest) vs per-branch (needs `suppliers.branch_id`) |
| Do prices need effective-dating? | If yes, `menu_item_prices.effective_from` is mandatory from day one; retrofitting it later loses price history |

Until these are answered, no branch data beyond the existing BGC settings will be created.
