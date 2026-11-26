# Wildflour Resto OS — data import specification

**Date:** 27 November 2026
**Status:** **DESIGN ONLY — not implemented.** No route, controller, service, model, migration or dependency has been added. This document is submitted for approval.
**Authorisation model:** Admin only. The five-role system is unchanged: Admin, HR Staff, Inventory Staff, POS Staff, Reservation Staff. No Manager role is reintroduced.

---

## 1. What exists today

| Question | Answer | Evidence |
|---|---|---|
| Is there an Admin import feature? | **No** | `routes/index.js` has no upload/import route |
| Any file-upload handling? | **No** — no `multer`, no parser dependency in `package.json` | `package.json` dependencies: bcrypt, connect-flash, dotenv, express, express-session, hbs, inquirer, mysql2, sequelize |
| Any CSV handling at all? | **Export only** — sales, payments, inventory, stock movements | `controllers/reportsController.js` (`csvEscape`, `toCsv`, `sendCsv`, `exportCsv`) |
| Is there a precedent for dry-run + counts? | **Yes** — `database/seeds/referenceData.js` (dry-run rollback, inserted/updated/unchanged) | that script |
| Are there audit helpers? | **Yes** — `recordAudit({ action, module, entityType, entityId, description, metadata, transaction })` | `services/auditService.js` |

The existing export code is the only reusable piece: its escaping logic should be reused for the invalid-row report so the two behave identically.

---

## 2. Required behaviours → implementation

| # | Requirement | Implementation |
|---|---|---|
| 1 | Upload CSV or XLSX | `POST /admin/imports/upload`, `multipart/form-data`, single file field, `memoryStorage` (never written to the ephemeral Render filesystem) |
| 2 | Parse securely | CSV: `csv-parse` with `columns: true`, `bom: true`, `relax_column_count: false`. XLSX: `exceljs` streaming reader, first sheet only, formula cells read as *values only* (never evaluated) |
| 3 | Preview | Session-stored parsed batch (hash + first 50 rows + counts); no DB writes |
| 4 | Validate required fields and types | Per-template schema table (§5); collect **all** errors per row, not just the first |
| 5 | Detect duplicates | Natural keys (§6) — intra-file duplicates **and** existing-row matches |
| 6 | Validate foreign keys | Resolve every referenced `category_name`, `supplier_name`, `menu_sku`, `ingredient_sku` before any write; a missing parent rejects the row |
| 7 | Identify missing or unverified values | Rows failing §4 of `wildflour-business-data-requirements.md` are rejected with that reason code |
| 8 | Downloadable invalid-row report | `GET /admin/imports/:batchId/rejects.csv` — original row number, column, rejected value, reason code, message |
| 9 | Admin confirmation | `POST /admin/imports/:batchId/apply` requires `requirePermission("admin", "update")` + CSRF + a typed confirmation string (`IMPORT <rowcount>`) |
| 10 | Transaction-safe apply | One `sequelize.transaction`; any failure rolls back the entire batch; no partial import |
| 11 | Audit with file hash and summary | `recordAudit({ action: "import.<template>", module: "admin", metadata: { sha256, filename, rows, inserted, updated, unchanged, skipped, rejected } })` **inside** the transaction |
| 12 | Counts displayed | inserted / updated / unchanged / skipped / rejected, rendered after apply and stored on the batch |

**Dry-run is the default.** The apply route demands an explicit `mode=apply` parameter; without it the run writes and rolls back, exactly like `seedReferenceData({ dryRun: true })`.

---

## 3. Data flow

```
upload → parse → normalise → validate → dedupe → resolve FKs
      → preview (session) ──► rejects.csv
      → [dry-run: BEGIN … rollback]  (default)
      → [apply:   BEGIN … audit … COMMIT]
      → summary
```

The parsed batch lives in the session (`req.session.importBatch`) with a 15-minute TTL and a maximum of 2,000 rows per file, so a large file cannot be used to exhaust memory on a 512 MB Render instance.

---

## 4. Permissions and routes

| Route | Method | Permission |
|---|---|---|
| `/admin/imports` | GET | `admin.view` |
| `/admin/imports/upload` | POST | `admin.update` |
| `/admin/imports/:batchId` | GET (preview) | `admin.update` |
| `/admin/imports/:batchId/rejects.csv` | GET | `admin.update` |
| `/admin/imports/:batchId/apply` | POST | `admin.update` |

No other role gains access. Inventory Staff keep their existing `inventory` create/update rights for **manual** entry; bulk import stays Admin-only because it can rewrite costs and balances.

---

## 5. Validation rules per template

| Template | Rule |
|---|---|
| `menu_items.csv` | `sku` ≤40 chars, unique, `^[A-Za-z0-9._-]+$`; `name` 1–120; `price` ≥0, 2dp; `is_taxable`/`is_available` in `{0,1}`; `category_name` must resolve or be created explicitly in the same batch; `verification_status` in the two allowed values |
| `inventory_items.csv` | `sku` unique; `unit` ∈ `{g,kg,ml,l,pc,pack,bottle,slice}`; `reorder_threshold` ≥0, 3dp; `unit_cost` ≥0, 4dp; `supplier_name` must resolve; `expires_at` `YYYY-MM-DD` and in the future |
| `ingredients.csv` | `ingredient_code` unique; `base_unit`/`purchase_unit` in the enum; `conversion_factor` >0, 3dp; `shelf_life_days` integer ≥0 |
| `suppliers.csv` | `name` unique, 3–120 chars, not a placeholder (`TBD`, `N/A`, `SUPPLIER 1`, contains `EXAMPLE`); `email` RFC-shaped if present; `is_active` ∈ `{0,1}` |
| `recipes.csv` | `menu_sku` resolves; `yield_portions` >0; `approved_by` present; one active version per menu item |
| `recipe_ingredients.csv` | `menu_sku` and `ingredient_sku` resolve; `quantity` >0, 3dp; `unit` **must equal** the inventory item's unit; duplicate (`menu_sku`,`ingredient_sku`) rejected |
| `opening_stock.csv` | `branch` matches an existing branch; `sku` resolves; `quantity` ≥0, 3dp; `counted_on` a real date ≤ today; `source_document_ref` and `authorized_verifier` mandatory; one opening balance per (branch, sku) — duplicates rejected |
| `purchase_records.csv` | `supplier` resolves; `item_sku` resolves; `quantity` >0; `unit_cost` >0; `received_on` ≤ today; `invoice_no` mandatory; duplicate (supplier, invoice_no, item) rejected |
| `physical_counts.csv` | `count_no` unique; `sku` resolves; `counted_quantity` ≥0; `system_quantity` from the file is **ignored** and re-read from the database at apply time; `authorized_verifier` mandatory |

Universal rules: max 2,000 rows/file, max 5 MB/file, UTF-8 only, header must match the template exactly (extra columns rejected, not ignored), no blank rows, no formulas.

---

## 6. Duplicate keys

| Entity | Natural key | Existing DB constraint |
|---|---|---|
| Menu item | `menu_items.sku` | `UNIQUE(sku)` |
| Menu category | `menu_categories.name` | `UNIQUE(name)` |
| Inventory item | `inventory_items.sku` | `UNIQUE(sku)` |
| Supplier | `suppliers.name` | `UNIQUE(name)` |
| Recipe line | (`menu_item_id`, `inventory_item_id`) | `UNIQUE(recipes_menu_item_id_inventory_item_id)` |
| Opening stock | (branch, sku) — **not enforceable in the current schema** | none |
| Purchase line | (supplier, invoice_no, item_sku) — **not enforceable** | none |
| Physical count | `inventory_counts.count_no` | `UNIQUE(count_no)` |

The two keys without a constraint are why §11 asks for migration 011; until then their duplicate protection exists only in the importer and is therefore weaker than the others.

---

## 7. Transaction and failure behaviour

- One transaction per batch, opened only after every row has passed validation.
- Any SQL error aborts the whole batch; the summary reports `0 inserted / 0 updated` and the row that failed, with its error code.
- **Never** `INSERT … ON DUPLICATE KEY UPDATE` and never the MySQL-only `VALUES()` alias syntax — the same portability rule the reference seed follows, so the importer is safe on TiDB.
- Sequence-sensitive numbers (PO/count numbers) are allocated through the existing pattern, not by counting rows.

---

## 8. Audit and provenance

Per batch:

```js
recordAudit({
  userId: admin.id,
  action: `import.${template}`,
  module: "admin",
  entityType: "import_batch",
  entityId: batch.id,
  description: `Imported ${inserted} ${template} row(s) from ${filename}`,
  metadata: { sha256, template, rows, inserted, updated, unchanged, skipped, rejected, dryRun },
  transaction,
});
```

Per imported row: `source_url`, `source_classification`, `source_document_ref`, `verified_by`, `date_recorded`, `verification_status` copied verbatim from the file — this is why migration 008 is required.

---

## 9. Security controls

| Risk | Control |
|---|---|
| Malicious file | MIME + extension allow-list (`.csv`, `.xlsx`), magic-byte check, 5 MB cap, 2,000-row cap |
| CSV formula injection (`=`, `+`, `-`, `@` at field start) | Prefix with `'` on export of rejects; reject the row on import for fields that must be numeric |
| XLSX zip bomb / external links | `exceljs` with `ignoreNodes` for formulas, no external link resolution, sheet size cap |
| Path traversal via filename | Filename never used for storage; memory-only, name recorded as metadata only |
| Replay / tampering between preview and apply | Batch id + `sha256` of the original bytes re-verified at apply time |
| Privilege escalation | `requirePermission("admin", "update")` on every route, CSRF on every POST |
| Resource exhaustion on Free plan | Row/size caps, 15-minute batch TTL, no background processing |
| PII / secrets in files | Importers accept no password, token or credential column |

---

## 10. Dependencies to add (not installed)

| Need | Proposal | Note |
|---|---|---|
| CSV parsing | `csv-parse` | Small, no transitive advisories of note |
| XLSX parsing | `exceljs` | Actively maintained; prefer over `xlsx` (SheetJS) whose npm build has a known prototype-pollution advisory |
| File upload | `multer` (memory storage) | Only if XLSX is confirmed as a requirement; CSV can be parsed from a text body |

The project currently reports pre-existing advisories (via `bcrypt` → `tar`, `@mapbox/node-pre-gyp`, `hbs`, `sequelize`/`uuid`), so dependency additions should be justified individually and reviewed with `npm audit` before approval.

---

## 11. Migrations required (proposal — not created, not run)

| # | Migration | Why |
|---|---|---|
| 008 | Provenance columns: `source_url`, `source_classification`, `source_document_ref`, `verified_by`, `date_recorded`, `verification_status` on `menu_items`, `inventory_items`, `suppliers`, `recipes` | The schema has no way to record where a value came from — the central requirement of this whole exercise |
| 009 | `branches` master + `branch_id` on `inventory_items`, `stock_movements`, `suppliers` | No branch dimension exists (see `wildflour-branch-data-assessment.md`) |
| 010 | `menu_item_prices (menu_item_id, branch_id, price, effective_from)` + `menu_items.price` retained as the default | One price column cannot hold branch prices |
| 011 | `opening_stock_batches` + `UNIQUE(branch_id, inventory_item_id)` guard; new `stock_movements.reference_type = 'opening'`; `purchase_invoices` for invoice-level dedupe | Duplicate opening stock and duplicate purchases must be impossible at the database level |
| 012 | `recipes.yield_portions`, `recipes.waste_pct`; `ingredient_units` conversion table; `recipes` unique key unchanged | Batch recipes cannot be converted to per-sale quantities without a yield |
| 013 | `import_batches` / `import_rows` tables (or a documented `audit_logs.metadata` convention) | Row-level provenance and a durable rejects report |

Each is additive; none deletes data. None is started without approval.

---

## 12. Template contract

All nine templates live in `database/imports/templates/`. Every row carries `source_*`, `verified_by`, `date_recorded` and `verification_status`.

| File | Required columns | Optional columns |
|---|---|---|
| `menu_items.csv` | `sku`, `name`, `category_name`, `price`, `is_taxable`, `is_available`, `brand`, `sales_channel`, `branch_scope`, `source_url`, `source_classification`, `source_accessed_on`, `verified_by`, `date_recorded`, `verification_status` | `description`, `external_product_id`, `source_published_on`, `source_document_ref`, `notes` |
| `inventory_items.csv` | `sku`, `name`, `unit`, `category_name`, `supplier_name`, `reorder_threshold`, `unit_cost`, `is_active`, `source_classification`, `verified_by`, `date_recorded`, `verification_status` | `storage_area`, `expires_at`, `source_url`, `source_document_ref`, `notes` |
| `ingredients.csv` | `ingredient_code`, `name`, `inventory_sku`, `base_unit`, `purchase_unit`, `conversion_factor`, `source_classification`, `verified_by`, `date_recorded`, `verification_status` | `allergens`, `shelf_life_days`, `storage_area`, `source_url`, `source_document_ref`, `notes` |
| `suppliers.csv` | `name`, `is_active`, `source_classification`, `verified_by`, `date_recorded`, `verification_status` | `contact_person`, `email`, `phone`, `address`, `source_url`, `source_document_ref`, `notes` |
| `recipes.csv` | `menu_sku`, `menu_name`, `yield_portions`, `yield_unit`, `approved_by`, `source_classification`, `verified_by`, `date_recorded`, `verification_status` | `version`, `effective_date`, `source_url`, `source_document_ref`, `notes` |
| `recipe_ingredients.csv` | `menu_sku`, `ingredient_sku`, `quantity`, `unit`, `source_classification`, `verified_by`, `date_recorded`, `verification_status` | `waste_pct`, `prep_note`, `source_url`, `source_document_ref`, `notes` |
| `opening_stock.csv` | `branch`, `sku`, `quantity`, `unit`, `counted_on`, `source_document_ref`, `authorized_verifier`, `recorded_on`, `date_recorded`, `verification_status` | `unit_cost`, `lot`, `expiry`, `notes` |
| `purchase_records.csv` | `supplier`, `po_no`, `invoice_no`, `item_sku`, `quantity`, `unit`, `unit_cost`, `received_on`, `received_by`, `source_document_ref`, `source_classification`, `verified_by`, `date_recorded`, `verification_status` | `ordered_on`, `notes` |
| `physical_counts.csv` | `branch`, `count_no`, `counted_on`, `counted_by`, `sku`, `counted_quantity`, `unit`, `source_document_ref`, `authorized_verifier`, `date_recorded`, `verification_status` | `system_quantity`, `variance`, `notes` |

**Example rows:** every template ships one or two rows whose identifiers begin `EXAMPLE-` / `EXAMPLE_BRANCH` and whose `verification_status` is `EXAMPLE_ONLY`. The importer must reject any row matching that pattern. They exist to show format, never to be loaded.

---

## 13. Test plan (for when implementation is approved)

| Test | Asserts |
|---|---|
| happy path, dry-run | reports inserted counts, writes nothing, row counts unchanged |
| happy path, apply | rows inserted, audit row written in the same transaction |
| re-import same file | `updated 0, unchanged N` — idempotent, no duplicates |
| duplicate within file | rejected with `DUPLICATE_IN_ROW_FILE`, nothing imported |
| missing FK | rejected with `UNKNOWN_REFERENCE`, nothing imported |
| invalid enum unit | rejected with `INVALID_UNIT` |
| example row present | rejected with `EXAMPLE_ROW` |
| blank verifier | rejected with `MISSING_VERIFIER` |
| 2,000+1 rows | rejected with `TOO_MANY_ROWS` |
| mid-batch SQL failure | whole batch rolled back, 0 inserted |
| non-Admin role | 403 |
| CSRF token absent | 403 |
| opening stock imported twice | second rejected, first unchanged |

---

## 14. Open decisions for the owner

1. CSV only, or CSV + XLSX (adds `exceljs` + `multer`)?
2. Should categories be creatable by import, or must they pre-exist?
3. Is `menu_items.price` the default-branch price, or should all prices move to `menu_item_prices` (migration 010)?
4. Are historic purchase records in scope for day one?
5. Which branch is the single reference branch until multi-branch is approved?
