# Wildflour Resto OS — business data requirements

**Date:** 27 November 2026
**Purpose:** state precisely what authentic Wildflour data the system needs, who must supply it, in what form, and what will be rejected. This is the request list to put in front of the restaurant owner / operations team.
**Current state:** **nothing on this list has been supplied.** No internal inventory, supplier, recipe, cost or stock document exists anywhere in the project.

---

## 1. What the system can and cannot do without this data

| Without this data | Consequence |
|---|---|
| Menu items | POS has nothing real to sell; the 27 existing items are `is_sample_data = 1` and are never carried into staging |
| Inventory items | No stock can be received, issued, counted or valued |
| Suppliers | Receiving has no supplier to attribute a delivery to; supplier history stays empty |
| Recipes | Sales complete but **do not deduct stock**; items stay flagged "requires recipe configuration" |
| Unit costs | Stock valuation is ₱0 and recipe costing is impossible |
| Opening stock | The first physical reality of the business is missing; every later movement is unanchored |
| Purchase records | No procurement history; gross-margin and price-variance reporting cannot start |

Nothing here is blocking the software. It is blocking the *authenticity* of the data, which is the whole point of this exercise.

---

## 2. Datasets required

### 2.1 Menu — current, per branch

| Field | Required | Format / rule |
|---|---|---|
| Item name | Yes | Exactly as printed on the current branch menu |
| Category | Yes | Must map to an existing or new `menu_categories.name` |
| Price | Yes | ₱, 2 decimals, **VAT-inclusive as printed** (the app extracts VAT, never adds it) |
| Description | No | Verbatim from the menu; never invented |
| Variant / size | No | e.g. "Half Loaf", "Glass / Bottle"; must be reflected in the item name or description |
| Availability | Yes | Available / unavailable at that branch |
| Taxable | Yes | Default 1; only 0 if the owner confirms an exemption |
| Branch | Yes | The branch whose menu this is |
| Source document | Yes | Photo/PDF filename + date, or official URL + access date |
| Verified by | Yes | Named person at Wildflour who confirms the menu is current |

**Why it cannot be derived:** prices are commercial decisions. The official site publishes them only as images, and (as of 27 Nov 2026) those images 404 for external clients.

### 2.2 Inventory items / ingredients

| Field | Required | Format / rule |
|---|---|---|
| SKU or item code | Yes | Stable internal code; must be unique |
| Name | Yes | As used in the kitchen |
| Base unit | Yes | One of `g, kg, ml, l, pc, pack, bottle, slice` — the app's enum |
| Purchase unit + conversion | Yes (if different) | e.g. "1 sack = 25 kg"; needed because the schema stores one unit only |
| Category | No | Dry goods, chilled, bakery, beverage, packaging… |
| Reorder threshold (par level) | Yes | In base unit |
| Unit cost | Yes | ₱ per base unit, 4 decimals; from an invoice or price list |
| Storage area | No | As used on site |
| Shelf life / expiry policy | No | Days; expiry is tracked per item, not per lot |
| Supplier | No | Must be an authorised supplier name |
| Source document | Yes | Invoice, price list, masterlist filename + date |

**Why it cannot be derived:** quantities and costs are private commercial information. There is no public source, and an estimate would corrupt every downstream valuation and margin figure.

### 2.3 Suppliers

| Field | Required | Format |
|---|---|---|
| Legal / trading name | Yes | Unique (schema enforces `UNIQUE(name)`) |
| Contact person | No | As documented |
| Email / phone / address | No | As documented |
| Notes (terms, lead time) | No | As documented |
| Active | Yes | Default 1 |
| Source document | Yes | Supplier contract, accredited-vendor list, or first invoice |

**Rule:** an invented supplier identity is a fabrication even if it is "obviously a placeholder". Blank is acceptable; a guess is not.

### 2.4 Recipes

| Field | Required | Format / rule |
|---|---|---|
| Menu item | Yes | Must resolve to an existing `menu_items.sku` |
| Ingredient | Yes | Must resolve to an existing `inventory_items.sku` |
| Quantity per portion/batch | Yes | 3 decimals, in the **same unit** as the inventory item |
| Yield (portions per batch) | Yes | Used to convert batch recipes to per-sale quantities |
| Waste / trim % | No | Percentage applied on top of the net quantity |
| Version / effective date | No | For change control |
| Approved by | Yes | Named chef or operations person |
| Source document | Yes | Recipe card, costing sheet, or standardised recipe manual |

**Hard rule:** a recipe is **never** inferred from a menu description ("contains gruyere" does not give grams). Items without an authorised recipe are paid normally, do not deduct stock, and are counted in the dashboard's "missing recipes" figure.

### 2.5 Opening stock

Opening stock is the most sensitive import in the system, because it defines the starting physical reality and can never be reconstructed later. Every row requires **all** of:

| Field | Required | Rule |
|---|---|---|
| Branch | Yes | Real branch; not defaulted to BGC |
| Inventory SKU | Yes | Must already exist |
| Quantity | Yes | Physical count, 3 decimals |
| Unit | Yes | Must match the inventory item unit |
| Unit cost | If documented | ₱ per base unit; leave 0.0000 when undocumented — never estimate |
| Physical count date | Yes | The date the count was taken |
| Source document | Yes | Signed count sheet reference |
| Authorised verifier | Yes | Name **and** role of the person who signed it |
| Recorded date | Yes | Date the record was entered |
| Classification | Yes | `VERIFIED_INTERNAL` only |

**Duplicate protection required:** one opening balance per (branch, SKU). A second import must be rejected, not merged.

### 2.6 Purchase / receiving records

Needed if the owner wants historic supplier pricing and margin reporting from day one. Without them the system still works — receiving starts fresh from the first delivery entered in the app.

| Field | Required |
|---|---|
| Supplier | Yes |
| Item + quantity + unit | Yes |
| Unit cost | Yes |
| Received date | Yes |
| Received by (staff) | Yes |
| Invoice / DR number | Yes |
| Source document | Yes (photo or PDF of the invoice/DR) |

---

## 3. Documents to obtain from Wildflour

Request in this order — each unlocks the next:

1. **Current menu for the designated branch** (photo or PDF, with the date it was printed/photographed). Unlocks: menu import, POS, prices.
2. **Ingredient / stock masterlist with base units and par levels.** Unlocks: inventory items, reorder alerts.
3. **Supplier list with accredited-vendor details.** Unlocks: suppliers, receipting, supplier history.
4. **Unit costs or current supplier price list.** Unlocks: stock valuation, recipe costing, margin.
5. **Recipe cards / costing sheets with yields.** Unlocks: automatic stock deduction from sales.
6. **Signed opening-stock count sheet per branch.** Unlocks: opening balances, variance reporting.
7. **Recent supplier invoices / delivery receipts** (optional, 1–3 months). Unlocks: historical purchase reporting.
8. **Physical count sheets** for the count date (optional, if counts are periodic). Unlocks: variance workflow.

Items 1–6 are the minimum for a truthful staging launch. Items 7–8 improve reporting depth.

---

## 4. Rejection criteria (applied by the importer, on purpose)

A row is **rejected, never corrected**, when:

- `verification_status` is not `VERIFIED_OFFICIAL` or `VERIFIED_INTERNAL`;
- it is an example row (`EXAMPLE_ONLY`, `EXAMPLE-` SKU, `EXAMPLE_BRANCH`);
- source document reference, verifier or recorded date is blank;
- an opening-stock row has no physical count date or no authorised verifier;
- a recipe line's unit differs from the inventory item unit;
- a supplier name looks like a placeholder ("TBD", "Supplier 1", "N/A", "EXAMPLE");
- a price is 0.00 for a menu item or 0.0000 for a cost without an explicit "cost not documented" flag;
- a value would have to be guessed to fill it.

**Empty beats invented. Every time.**

---

## 5. Who supplies what

| Role | Responsibility |
|---|---|
| Owner / operations head | Approves which branch and which menu are the reference; signs off prices |
| Branch manager | Confirms menu currency, provides the menu document |
| Kitchen / pastry chef | Recipes, yields, waste factors |
| Inventory officer | Item masterlist, par levels, opening count sheet, supplier list |
| Accounting | Unit costs, invoices, supplier terms |
| Wildflour IT / data owner | Confirms which documents may be used and who is the authorised verifier |
| System admin (this project) | Validates format, runs dry-run, reports rejects, imports only approved rows |

---

## 6. Format of submission

| Accept | Notes |
|---|---|
| CSV | UTF-8, comma-separated, one header row, no merged cells, no formulas |
| XLSX | One sheet per template, header row in row 1 |
| PDF / photo of a document | Accepted as the **source document**; the values still need to be transcribed into the template |
| Free text | Not accepted for import; may be used to fill a template during review |

Every submitted file gets: filename recorded, SHA-256 recorded at import time, and a row-level audit entry naming the verifier.

---

## 7. Current gap summary

| Dataset | Supplied? | Blocking |
|---|---|---|
| Current branch menu | No (only 7 retail products publicly verified) | Menu, POS, prices |
| Ingredient masterlist | No | Inventory |
| Suppliers | No | Receiving |
| Unit costs | No | Valuation, costing |
| Recipes + yields | No | Stock deduction on sale |
| Opening stock + count sheet | No | Opening balances |
| Purchase history | No | Historical reporting |
