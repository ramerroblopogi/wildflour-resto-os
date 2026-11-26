/**
 * Business-data import service.
 *
 * Read the whole file, validate every row, then either apply it in ONE
 * transaction or write nothing. There is no "partial import" state.
 *
 * Safety rules encoded here
 * -------------------------
 * 1. Dry run is the default; the caller must ask explicitly for `dryRun:false`.
 * 2. A single invalid row aborts the batch — rows are never silently dropped.
 * 3. Example rows (`EXAMPLE_ONLY`, or any cell starting with `EXAMPLE`) are
 *    rejected, so template samples can never enter a business table.
 * 4. Only VERIFIED_OFFICIAL / VERIFIED_INTERNAL rows are importable, and each
 *    needs its own evidence (URL + access date, or document + verifier).
 * 5. An imported row is never marked `is_sample_data`.
 * 6. Quantities are never taken from an item master: only opening_stock writes
 *    a balance, and only once per branch and item.
 * 7. Imports cannot run before the provenance/batch schema exists; the
 *    readiness check reports exactly which migration is missing.
 */
import { QueryTypes } from "sequelize";
import {
  sequelize,
  MenuItem,
  MenuCategory,
  InventoryItem,
  InventoryCategory,
  Supplier,
  StockMovement,
} from "../models/index.js";
import config from "../config/env.js";
import { recordAudit } from "./auditService.js";
import { getSettings } from "./settingsService.js";
import { parseCsv, toCsv } from "../utils/csv.js";
import {
  TEMPLATES,
  IMPORTABLE_STATUSES,
  VERIFICATION_STATUSES,
} from "./importTemplates.js";

export class ImportError extends Error {
  constructor(message, { status = 400, code = "IMPORT_ERROR", details = null } = {}) {
    super(message);
    this.name = "ImportError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/* ── small helpers ────────────────────────────────────────────────────────── */

/** Accent- and punctuation-insensitive comparison key. */
function normaliseKey(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function q3(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

/**
 * Columns that identify a record. Only these are scanned for template markers,
 * so a legitimate value such as "Example Street" in an address field is not
 * mistaken for a template row, while "EXAMPLE SUPPLIER ONE" and
 * "EXAMPLE-INV-0001" are always caught.
 */
const MARKER_COLUMNS = new Set([
  "sku",
  "name",
  "branch",
  "branch_code",
  "supplier_name",
  "category_name",
  "menu_sku",
  "ingredient_sku",
  "ingredient_code",
  "invoice_no",
  "count_no",
  "po_no",
  "verification_status",
  "source_classification",
]);

/** Returns the offending cell when a row looks like a shipped template example. */
function findExampleMarker(values) {
  for (const [column, raw] of Object.entries(values)) {
    if (!MARKER_COLUMNS.has(column)) continue;
    const cell = String(raw ?? "").trim();
    if (!cell) continue;
    const upper = cell.toUpperCase();
    if (upper === "EXAMPLE_ONLY") return cell;
    if (/^EXAMPLE[\s_-]/.test(upper)) return cell;
  }
  return null;
}

/** Other Wildflour group brands must never be imported as this brand. */
const FOREIGN_BRANDS = [
  "littleflour",
  "wildflouritalian",
  "anticosteria",
  "pinks",
  "farmacy",
  "georgeandonnies",
  "pizzasisters",
  "keimaki",
  "wildflourburger",
  "wildflourpizza",
];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value) {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/* ── schema readiness ─────────────────────────────────────────────────────── */

async function schemaSnapshot() {
  const tables = await sequelize.query(
    "SELECT table_name AS tname FROM information_schema.tables WHERE table_schema = DATABASE()",
    { type: QueryTypes.SELECT }
  );
  const columns = await sequelize.query(
    "SELECT table_name AS tname, column_name AS cname, column_type AS ctype " +
      "FROM information_schema.columns WHERE table_schema = DATABASE()",
    { type: QueryTypes.SELECT }
  );

  const tableSet = new Set(
    tables.map((row) => String(row.tname ?? row.TABLE_NAME ?? "").toLowerCase())
  );
  const columnMap = new Map();
  const typeMap = new Map();
  for (const row of columns) {
    const table = String(row.tname ?? row.TABLE_NAME ?? "").toLowerCase();
    const column = String(row.cname ?? row.COLUMN_NAME ?? "").toLowerCase();
    if (!columnMap.has(table)) columnMap.set(table, new Set());
    columnMap.get(table).add(column);
    typeMap.set(`${table}.${column}`, String(row.ctype ?? row.COLUMN_TYPE ?? ""));
  }

  return {
    hasTable: (table) => tableSet.has(String(table).toLowerCase()),
    hasColumn: (table, column) =>
      Boolean(columnMap.get(String(table).toLowerCase())?.has(String(column).toLowerCase())),
    columnType: (table, column) =>
      typeMap.get(`${String(table).toLowerCase()}.${String(column).toLowerCase()}`) || "",
  };
}

/**
 * Reports whether a template can run against the current schema.
 * Used by the UI and re-checked before every apply, so a half-migrated
 * database fails loudly instead of mid-transaction.
 */
export async function readinessFor(templateKey) {
  const template = TEMPLATES[templateKey];
  if (!template) return { ready: false, missing: ["Unknown template"] };
  if (!template.enabled) {
    return { ready: false, missing: [template.disabledReason] };
  }

  const schema = await schemaSnapshot();
  const missing = [];

  for (const table of template.requires.tables || []) {
    if (!schema.hasTable(table)) missing.push(`table \`${table}\` (migration not applied)`);
  }
  for (const [table, required] of Object.entries(template.requires.columns || {})) {
    if (!schema.hasTable(table)) continue;
    for (const column of required) {
      if (!schema.hasColumn(table, column)) {
        missing.push(`column \`${table}.${column}\` (migration 008 not applied)`);
      }
    }
  }
  for (const [table, spec] of Object.entries(template.requires.enumValues || {})) {
    const type = schema.columnType(table, "type");
    for (const value of spec.type || []) {
      if (type && !type.includes(`'${value}'`)) {
        missing.push(`enum value \`${table}.type = '${value}'\` (migration 011 not applied)`);
      }
    }
  }

  return { ready: missing.length === 0, missing };
}

export async function readinessOverview() {
  const overview = {};
  for (const key of Object.keys(TEMPLATES)) {
    if (!TEMPLATES[key].enabled) {
      overview[key] = { ready: false, missing: [TEMPLATES[key].disabledReason] };
      continue;
    }
    overview[key] = await readinessFor(key);
  }
  return overview;
}

/* ── referential context ──────────────────────────────────────────────────── */

/** Supplier attributes compared to decide update vs unchanged. */
const SUPPLIER_FIELDS = {
  contactPerson: "contact_person",
  email: "email",
  phone: "phone",
  address: "address",
  isActive: "is_active",
  sourceUrl: "source_url",
  sourceClassification: "source_classification",
  sourceDocumentRef: "source_document_ref",
  verifiedBy: "verified_by",
  dateRecorded: "date_recorded",
  verificationStatus: "verification_status",
  notes: "notes",
};

function truthy(value) {
  return value === true || value === 1 || value === "1" || String(value).toLowerCase() === "true";
}

function dateKeyOf(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10);
}

/** Loose equality across the shapes Sequelize and a CSV row can produce. */
function sameValue(existing, incoming) {
  if (isBlank(existing) && isBlank(incoming)) return true;
  if (isBlank(existing) || isBlank(incoming)) return false;
  if (existing instanceof Date || incoming instanceof Date) {
    return dateKeyOf(existing) === dateKeyOf(incoming);
  }
  if (typeof existing === "boolean" || typeof incoming === "boolean") {
    return truthy(existing) === truthy(incoming);
  }
  if (typeof existing === "number" || typeof incoming === "number") {
    return Number(existing) === Number(incoming);
  }
  return String(existing).trim() === String(incoming).trim();
}

/**
 * A blank cell never counts as a change, mirroring the writer, which never
 * erases provenance with an absent value.
 */
function supplierChanged(existing, data) {
  for (const [attribute, column] of Object.entries(SUPPLIER_FIELDS)) {
    const incoming = data[column];
    if (isBlank(incoming)) continue;
    if (!sameValue(existing[attribute], incoming)) return true;
  }
  return false;
}

async function loadContext() {
  const settings = await getSettings(["restaurant_name", "branch_name", "branch_address"]);
  const [menuCategories, inventoryCategories, suppliers, menuItems, items, openingRows] =
    await Promise.all([
      MenuCategory.findAll({ attributes: ["id", "name"] }),
      InventoryCategory.findAll({ attributes: ["id", "name"] }),
      Supplier.findAll({
        attributes: ["id", "name", ...Object.keys(SUPPLIER_FIELDS)],
      }),
      MenuItem.findAll({ attributes: ["id", "sku", "name", "price", "description", "categoryId"] }),
      InventoryItem.findAll({
        attributes: ["id", "sku", "name", "unit", "unitCost", "reorderThreshold"],
      }),
      sequelize.query(
        "SELECT branch_code, inventory_item_id FROM opening_stock_batches",
        { type: QueryTypes.SELECT }
      ).catch(() => []),
    ]);

  const byName = (rows) =>
    new Map(rows.map((row) => [normaliseKey(row.name), row]));
  const bySku = (rows) => new Map(rows.map((row) => [normaliseKey(row.sku), row]));

  return {
    settings,
    brandKeys: [
      normaliseKey(settings.restaurant_name),
      normaliseKey(config.brand.restaurantName),
    ].filter(Boolean),
    branchKeys: [
      normaliseKey(settings.branch_name),
      normaliseKey(config.brand.branch),
    ].filter(Boolean),
    menuCategoryByName: byName(menuCategories),
    inventoryCategoryByName: byName(inventoryCategories),
    supplierByName: byName(suppliers),
    menuItemBySku: bySku(menuItems),
    itemBySku: bySku(items),
    openingKey: new Set(
      openingRows.map(
        (row) => `${normaliseKey(row.branch_code)}|${row.inventory_item_id}`
      )
    ),
  };
}

/* ── cell validation ──────────────────────────────────────────────────────── */

function coerce(column, raw, errors, rowNumber) {
  const value = isBlank(raw) ? "" : String(raw).trim();
  const push = (code, message) =>
    errors.push({ rowNumber, column: column.name, code, message, value });

  if (value === "") {
    if (column.required) push("MISSING_VALUE", `${column.name} is required.`);
    return undefined;
  }

  if (column.type === "enum") {
    const upper = value.toUpperCase();
    const match = column.values.find((entry) => entry.toUpperCase() === upper);
    if (!match) {
      push(
        "INVALID_ENUM",
        `${column.name} must be one of: ${column.values.join(", ")}.`
      );
      return undefined;
    }
    return match;
  }

  if (column.type === "bool") {
    const lower = value.toLowerCase();
    if (["1", "true", "yes", "y"].includes(lower)) return true;
    if (["0", "false", "no", "n"].includes(lower)) return false;
    push("INVALID_BOOL", `${column.name} must be 0/1, true/false, yes/no.`);
    return undefined;
  }

  if (column.type === "decimal") {
    if (!/^-?\d+(\.\d+)?$/.test(value)) {
      push("INVALID_NUMBER", `${column.name} must be a number.`);
      return undefined;
    }
    const number = Number(value);
    const decimals = (value.split(".")[1] || "").length;
    if (column.scale !== undefined && decimals > column.scale) {
      push(
        "INVALID_NUMBER",
        `${column.name} allows at most ${column.scale} decimal place(s).`
      );
      return undefined;
    }
    if (column.min !== undefined && number < column.min) {
      push("OUT_OF_RANGE", `${column.name} must be at least ${column.min}.`);
      return undefined;
    }
    if (column.max !== undefined && number > column.max) {
      push("OUT_OF_RANGE", `${column.name} must be at most ${column.max}.`);
      return undefined;
    }
    return number;
  }

  if (column.type === "date") {
    if (!isRealDate(value)) {
      push("INVALID_DATE", `${column.name} must be a real date formatted YYYY-MM-DD.`);
      return undefined;
    }
    return value;
  }

  if (column.pattern && !column.pattern.test(value)) {
    push("INVALID_FORMAT", `${column.name} may only use letters, digits, dot, dash, underscore.`);
    return undefined;
  }
  if (column.min && value.length < column.min) {
    push("TOO_SHORT", `${column.name} must be at least ${column.min} characters.`);
    return undefined;
  }
  if (column.max && value.length > column.max) {
    push("TOO_LONG", `${column.name} must be at most ${column.max} characters.`);
    return undefined;
  }
  return value;
}

/* ── analysis ─────────────────────────────────────────────────────────────── */

const NATURAL_KEYS = {
  suppliers: (data) => [data.name],
  inventory_items: (data) => [data.sku],
  menu_items: (data) => [data.sku],
  opening_stock: (data) => [data.branch, data.sku],
};

function emptyCounts() {
  return { total: 0, insert: 0, update: 0, unchanged: 0, duplicate: 0, rejected: 0 };
}

/**
 * Parses and validates a file without writing anything.
 * Returns rows with a status of insert | update | unchanged | duplicate | reject.
 */
export async function analyseImport({ templateKey, text }) {
  const template = TEMPLATES[templateKey];
  if (!template) {
    throw new ImportError(`Unknown import template "${templateKey}".`, {
      status: 404,
      code: "UNKNOWN_TEMPLATE",
    });
  }
  if (!template.enabled) {
    throw new ImportError(template.disabledReason, {
      status: 409,
      code: "TEMPLATE_DISABLED",
    });
  }

  const readiness = await readinessFor(templateKey);
  if (!readiness.ready) {
    throw new ImportError(
      "This import needs a database change that has not been applied yet.",
      { status: 409, code: "NOT_READY", details: readiness.missing }
    );
  }

  const parsed = parseCsv(text);
  const errors = [...parsed.errors];
  const warnings = [];
  const counts = emptyCounts();
  const expected = template.columns.map((column) => column.name);

  const fatal = parsed.errors.some((error) =>
    ["FILE_TOO_LARGE", "EMPTY_FILE", "MISSING_HEADER", "TOO_MANY_ROWS", "DUPLICATE_COLUMN"].includes(
      error.code
    )
  );

  const missingColumns = template.columns
    .filter((column) => column.required && !parsed.headers.includes(column.name))
    .map((column) => column.name);
  const unknownColumns = parsed.headers.filter(
    (header) => header && !expected.includes(header)
  );

  if (missingColumns.length) {
    errors.push({
      rowNumber: 1,
      column: null,
      code: "MISSING_COLUMN",
      message: `Missing required column(s): ${missingColumns.join(", ")}. Download the template.`,
      value: "",
    });
  }
  if (unknownColumns.length) {
    errors.push({
      rowNumber: 1,
      column: null,
      code: "UNKNOWN_COLUMN",
      message: `Unknown column(s): ${unknownColumns.join(", ")}. The header must match the template exactly.`,
      value: "",
    });
  }

  if (fatal || missingColumns.length || unknownColumns.length) {
    return { template, headers: parsed.headers, errors, warnings, rows: [], counts };
  }

  const context = await loadContext();
  const seenKeys = new Map();
  const rows = [];

  for (const record of parsed.rows) {
    const rowNumber = record.number;
    const rowErrors = [];
    const rowWarnings = [];

    // Rule 3: template example rows can never be imported.
    const exampleCell = findExampleMarker(record.values);
    if (exampleCell !== null) {
      errors.push({
        rowNumber,
        column: null,
        code: "EXAMPLE_ROW",
        message:
          "This is a template example row (EXAMPLE_*). Replace every EXAMPLE value with verified business data.",
        value: String(exampleCell).slice(0, 80),
      });
      counts.rejected += 1;
      counts.total += 1;
      rows.push({ number: rowNumber, data: {}, status: "reject" });
      continue;
    }

    const data = {};
    for (const column of template.columns) {
      const value = coerce(column, record.values[column.name], rowErrors, rowNumber);
      if (value !== undefined) data[column.name] = value;
    }

    // Rule 4: provenance and verification.
    const status = data.verification_status;
    if (status && !IMPORTABLE_STATUSES.includes(status)) {
      rowErrors.push({
        rowNumber,
        column: "verification_status",
        code: "NOT_IMPORTABLE",
        message: "Only VERIFIED_OFFICIAL or VERIFIED_INTERNAL rows can be imported.",
        value: status,
      });
    }
    if (
      data.source_classification &&
      !VERIFICATION_STATUSES.includes(data.source_classification)
    ) {
      rowErrors.push({
        rowNumber,
        column: "source_classification",
        code: "INVALID_ENUM",
        message: `source_classification must be one of: ${VERIFICATION_STATUSES.join(", ")}.`,
        value: data.source_classification,
      });
    }
    if (
      data.source_classification &&
      status &&
      data.source_classification !== status
    ) {
      rowErrors.push({
        rowNumber,
        column: "source_classification",
        code: "STATUS_MISMATCH",
        message: "source_classification and verification_status must agree.",
        value: data.source_classification,
      });
    }
    if (status === "VERIFIED_OFFICIAL" && !data.source_url) {
      rowErrors.push({
        rowNumber,
        column: "source_url",
        code: "MISSING_SOURCE",
        message: "VERIFIED_OFFICIAL needs the source URL it was read from.",
        value: "",
      });
    }
    if (status === "VERIFIED_INTERNAL" && !data.source_document_ref) {
      rowErrors.push({
        rowNumber,
        column: "source_document_ref",
        code: "MISSING_SOURCE",
        message: "VERIFIED_INTERNAL needs the document or count-sheet reference.",
        value: "",
      });
    }
    // Opening stock names the person in `authorized_verifier`; every other
    // template uses `verified_by`.
    const verifierColumn =
      templateKey === "opening_stock" ? "authorized_verifier" : "verified_by";
    if (!data[verifierColumn]) {
      rowErrors.push({
        rowNumber,
        column: verifierColumn,
        code: "MISSING_VERIFIER",
        message: "Name the person who confirmed this row.",
        value: "",
      });
    }
    if (!data.date_recorded) {
      rowErrors.push({
        rowNumber,
        column: "date_recorded",
        code: "MISSING_DATE",
        message: "date_recorded is required.",
        value: "",
      });
    }

    // Brand separation for menu items.
    if (templateKey === "menu_items" && data.brand) {
      const key = normaliseKey(data.brand);
      if (FOREIGN_BRANDS.some((brand) => key.includes(brand))) {
        rowErrors.push({
          rowNumber,
          column: "brand",
          code: "FOREIGN_BRAND",
          message:
            "That brand belongs to another Wildflour concept. Only Wildflour Café + Bakery data may be imported.",
          value: data.brand,
        });
      } else if (!context.brandKeys.includes(key)) {
        rowErrors.push({
          rowNumber,
          column: "brand",
          code: "BRAND_MISMATCH",
          message: `brand must be "${context.settings.restaurant_name || config.brand.restaurantName}".`,
          value: data.brand,
        });
      }
    }

    // Branch scope: only the configured branch may be imported today.
    const branchValue =
      templateKey === "opening_stock" ? data.branch : data.branch_scope;
    if (branchValue) {
      if (!context.branchKeys.includes(normaliseKey(branchValue))) {
        rowErrors.push({
          rowNumber,
          column: templateKey === "opening_stock" ? "branch" : "branch_scope",
          code: "BRANCH_NOT_CONFIGURED",
          message: `This system is configured for "${
            context.settings.branch_name || config.brand.branch
          }". Import that branch first; other branches need the multi-branch change.`,
          value: branchValue,
        });
      }
    }

    // Foreign keys must resolve now; the importer never creates parents.
    const resolved = {};
    if (templateKey === "menu_items" && data.category_name) {
      const category = context.menuCategoryByName.get(normaliseKey(data.category_name));
      if (!category) {
        rowErrors.push({
          rowNumber,
          column: "category_name",
          code: "UNKNOWN_CATEGORY",
          message: `No menu category named "${data.category_name}".`,
          value: data.category_name,
        });
      } else {
        resolved.categoryId = category.id;
      }
    }
    if (templateKey === "inventory_items") {
      if (data.category_name) {
        const category = context.inventoryCategoryByName.get(
          normaliseKey(data.category_name)
        );
        if (!category) {
          rowErrors.push({
            rowNumber,
            column: "category_name",
            code: "UNKNOWN_CATEGORY",
            message: `No inventory category named "${data.category_name}".`,
            value: data.category_name,
          });
        } else {
          resolved.categoryId = category.id;
        }
      }
      if (data.supplier_name) {
        const supplier = context.supplierByName.get(normaliseKey(data.supplier_name));
        if (!supplier) {
          rowErrors.push({
            rowNumber,
            column: "supplier_name",
            code: "UNKNOWN_SUPPLIER",
            message: `No supplier named "${data.supplier_name}". Import suppliers first.`,
            value: data.supplier_name,
          });
        } else {
          resolved.supplierId = supplier.id;
        }
      }
    }
    if (templateKey === "opening_stock") {
      const item = context.itemBySku.get(normaliseKey(data.sku));
      if (!item) {
        rowErrors.push({
          rowNumber,
          column: "sku",
          code: "UNKNOWN_ITEM",
          message: `No inventory item with SKU "${data.sku}".`,
          value: data.sku,
        });
      } else if (
        data.unit &&
        String(item.unit).toLowerCase() !== String(data.unit).toLowerCase()
      ) {
        rowErrors.push({
          rowNumber,
          column: "unit",
          code: "UNIT_MISMATCH",
          message: `This item is stocked in ${item.unit}; the count says ${data.unit}.`,
          value: data.unit,
        });
      } else {
        resolved.itemId = item.id;
        resolved.item = item;
      }
    }

    // Duplicate policy.
    let status_ = "insert";
    let existingId = null;
    const keyParts = (NATURAL_KEYS[templateKey] || (() => []))(data);
    const key = keyParts.map(normaliseKey).join("|");

    if (keyParts.every((part) => !isBlank(part))) {
      if (seenKeys.has(key)) {
        rowErrors.push({
          rowNumber,
          column: NATURAL_KEYS[templateKey][0],
          code: "DUPLICATE_IN_FILE",
          message: `Duplicate of row ${seenKeys.get(key)} in this file.`,
          value: keyParts.join(" / "),
        });
      } else {
        seenKeys.set(key, rowNumber);
      }
    }

    if (templateKey === "suppliers") {
      const existing = context.supplierByName.get(normaliseKey(data.name));
      if (existing) {
        existingId = existing.id;
        status_ = supplierChanged(existing, data) ? "update" : "unchanged";
      }
    } else if (templateKey === "menu_items" || templateKey === "inventory_items") {
      const existing =
        templateKey === "menu_items"
          ? context.menuItemBySku.get(normaliseKey(data.sku))
          : context.itemBySku.get(normaliseKey(data.sku));
      if (existing) {
        existingId = existing.id;
        status_ = "unchanged";
        if (templateKey === "menu_items") {
          if (
            Number(existing.price) !== Number(data.price) ||
            (existing.name || "") !== (data.name || "") ||
            (existing.description || "") !== (data.description || "")
          ) {
            status_ = "update";
          }
        } else if (
          Number(existing.reorderThreshold) !== Number(data.reorder_threshold || 0) ||
          Number(existing.unitCost) !== Number(data.unit_cost || 0)
        ) {
          status_ = "update";
        }
      }
    } else if (templateKey === "opening_stock") {
      const existingKey = `${normaliseKey(data.branch)}|${resolved.itemId}`;
      if (resolved.itemId && context.openingKey.has(existingKey)) {
        rowErrors.push({
          rowNumber,
          column: "sku",
          code: "OPENING_ALREADY_RECORDED",
          message:
            "Opening stock for this branch and item already exists. Opening balances are imported once and never merged.",
          value: data.sku,
        });
        status_ = "duplicate";
      }
    }

    if (
      ["inventory_items", "opening_stock"].includes(templateKey) &&
      (data.unit_cost === 0 || data.unit_cost === undefined)
    ) {
      rowWarnings.push({
        rowNumber,
        column: "unit_cost",
        code: "COST_NOT_DOCUMENTED",
        message: "No unit cost recorded; stock value will be ₱0 until a cost is documented.",
      });
    }

    if (rowErrors.length) {
      errors.push(...rowErrors);
      counts.rejected += 1;
      status_ = "reject";
    } else if (status_ === "duplicate") {
      counts.duplicate += 1;
    } else {
      counts[status_] += 1;
    }

    counts.total += 1;
    warnings.push(...rowWarnings);
    rows.push({ number: rowNumber, data, status: status_, existingId, resolved });
  }

  return { template, headers: parsed.headers, errors, warnings, rows, counts };
}

/* ── writers ──────────────────────────────────────────────────────────────── */

/** On update, absent provenance must not erase provenance already on record. */
function withoutEmptyProvenance(payload) {
  for (const key of [
    "sourceUrl",
    "sourceClassification",
    "sourceDocumentRef",
    "verifiedBy",
    "dateRecorded",
    "verificationStatus",
  ]) {
    if (payload[key] === null || payload[key] === undefined) delete payload[key];
  }
  return payload;
}

function provenancePayload(data) {
  return {
    sourceUrl: data.source_url ?? null,
    sourceClassification: data.source_classification ?? data.verification_status ?? null,
    sourceDocumentRef: data.source_document_ref ?? null,
    verifiedBy: data.verified_by ?? null,
    dateRecorded: data.date_recorded ?? null,
    verificationStatus: data.verification_status ?? null,
  };
}

async function writeSupplier({ row, transaction }) {
  if (row.status === "unchanged") return "unchanged";

  const data = row.data;
  const payload = { ...provenancePayload(data), isActive: data.is_active !== false };
  if (data.name !== undefined) payload.name = data.name;
  if (row.status === "update") withoutEmptyProvenance(payload);
  for (const [column, field] of [
    ["contact_person", "contactPerson"],
    ["email", "email"],
    ["phone", "phone"],
    ["address", "address"],
    ["notes", "notes"],
  ]) {
    if (data[column] !== undefined) payload[field] = data[column];
  }

  if (row.status === "insert") {
    await Supplier.create(payload, { transaction });
    return "inserted";
  }

  const existing = await Supplier.findByPk(row.existingId, { transaction });
  if (!existing) throw new ImportError("The supplier to update no longer exists.", {
    status: 409,
    code: "ROW_DISAPPEARED",
  });
  await existing.update(payload, { transaction });
  return "updated";
}

async function writeMenuItem({ row, transaction }) {
  if (row.status === "unchanged") return "unchanged";

  const data = row.data;
  const payload = {
    ...provenancePayload(data),
    name: data.name,
    sku: data.sku,
    price: data.price,
    categoryId: row.resolved.categoryId ?? null,
    isTaxable: data.is_taxable !== false,
    isAvailable: data.is_available !== false,
    isSampleData: false,
  };
  if (data.description !== undefined) payload.description = data.description;
  if (row.status === "update") withoutEmptyProvenance(payload);

  if (row.status === "insert") {
    await MenuItem.create(payload, { transaction });
    return "inserted";
  }

  const existing = await MenuItem.findByPk(row.existingId, { transaction });
  if (!existing) throw new ImportError("The menu item to update no longer exists.", {
    status: 409,
    code: "ROW_DISAPPEARED",
  });
  await existing.update(payload, { transaction });
  return "updated";
}

async function writeInventoryItem({ row, transaction }) {
  if (row.status === "unchanged") return "unchanged";

  const data = row.data;
  const payload = {
    ...provenancePayload(data),
    name: data.name,
    sku: data.sku,
    unit: data.unit,
    isActive: data.is_active !== false,
    isSampleData: false,
  };
  // An omitted optional parent must not clear one already linked.
  if (row.resolved.categoryId !== undefined) payload.categoryId = row.resolved.categoryId;
  if (row.resolved.supplierId !== undefined) payload.supplierId = row.resolved.supplierId;
  if (row.status === "update") withoutEmptyProvenance(payload);
  // A quantity is never imported as master data.
  if (data.reorder_threshold !== undefined) payload.reorderThreshold = data.reorder_threshold;
  if (data.unit_cost !== undefined) payload.unitCost = data.unit_cost;
  if (data.storage_area !== undefined) payload.storageArea = data.storage_area;
  if (data.expires_at !== undefined) payload.expiresAt = data.expires_at;
  if (data.notes !== undefined) payload.notes = data.notes;

  if (row.status === "insert") {
    await InventoryItem.create(payload, { transaction });
    return "inserted";
  }

  const existing = await InventoryItem.findByPk(row.existingId, { transaction });
  if (!existing) throw new ImportError("The inventory item to update no longer exists.", {
    status: 409,
    code: "ROW_DISAPPEARED",
  });
  await existing.update(payload, { transaction });
  return "updated";
}

async function writeOpeningStock({ row, transaction, user, ordinal, stamp }) {
  const data = row.data;
  const item = await InventoryItem.findByPk(row.resolved.itemId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!item) {
    throw new ImportError(`Inventory item ${data.sku} disappeared during the import.`, {
      status: 409,
      code: "ROW_DISAPPEARED",
    });
  }

  const quantity = Number(data.quantity);
  const balance = q3(Number(item.quantityOnHand) + quantity);
  const batchNo = `OS-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${stamp}-${String(
    ordinal
  ).padStart(4, "0")}`;

  const openingInsert = await sequelize.query(
    "INSERT INTO opening_stock_batches " +
      "(batch_no, branch_code, inventory_item_id, quantity, unit, unit_cost, counted_on, " +
      "source_document_ref, authorized_verifier, recorded_on, verification_status, " +
      "import_batch_id, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())",
    {
      replacements: [
        batchNo,
        data.branch,
        item.id,
        quantity,
        data.unit,
        data.unit_cost ?? null,
        data.counted_on,
        data.source_document_ref,
        data.authorized_verifier,
        data.recorded_on,
        data.verification_status,
        row.importBatchId ?? null,
      ],
      transaction,
    }
  );
  const openingStockId = insertedId(openingInsert);

  await StockMovement.create(
    {
      inventoryItemId: item.id,
      type: "opening",
      quantityDelta: quantity,
      balanceAfter: balance,
      unitCost: data.unit_cost ?? null,
      referenceType: "opening_stock",
      referenceId: openingStockId,
      notes: `Opening count ${data.counted_on} · ${data.source_document_ref}`.slice(0, 400),
      userId: user?.id ?? null,
    },
    { transaction }
  );

  const updates = { quantityOnHand: balance };
  if (data.unit_cost !== undefined) updates.unitCost = data.unit_cost;
  await item.update(updates, { transaction });

  return "inserted";
}

const WRITERS = {
  suppliers: writeSupplier,
  menu_items: writeMenuItem,
  inventory_items: writeInventoryItem,
  opening_stock: writeOpeningStock,
};

/* ── apply ────────────────────────────────────────────────────────────────── */

/**
 * `sequelize.query` returns `[insertId, affectedRows]` for a raw INSERT on this
 * connection (not an OkPacket), so accept both shapes.
 */
function insertedId(result) {
  const first = Array.isArray(result) ? result[0] : result;
  if (typeof first === "number" || typeof first === "bigint") return Number(first);
  if (first && first.insertId !== undefined && first.insertId !== null) {
    return Number(first.insertId);
  }
  return null;
}

async function createBatch({ templateKey, filename, sha256, mode, total, user, transaction }) {
  const inserted = await sequelize.query(
    "INSERT INTO import_batches " +
      "(template, filename, sha256, mode, total_rows, inserted, updated, unchanged, " +
      "skipped, rejected, status, applied_by, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 'preview', ?, NOW(), NOW())",
    {
      replacements: [
        templateKey,
        filename ? String(filename).slice(0, 255) : null,
        sha256,
        mode,
        total,
        0,
        user?.id ?? null,
      ],
      transaction,
    }
  );
  return insertedId(inserted);
}

/**
 * Applies a file. `dryRun` defaults to true and performs the whole write inside
 * a transaction that is always rolled back, so the preview counts are real.
 */
export async function applyImport({
  templateKey,
  text,
  user,
  req = null,
  filename = null,
  sha256 = "",
  dryRun = true,
  afterRow = null,
}) {
  const analysis = await analyseImport({ templateKey, text });

  if (analysis.errors.length) {
    throw new ImportError(
      `${analysis.errors.length} problem(s) found; nothing was imported.`,
      { status: 400, code: "VALIDATION_FAILED", details: analysis.errors }
    );
  }
  if (!analysis.rows.length) {
    throw new ImportError("The file has no data rows.", {
      status: 400,
      code: "NOTHING_TO_IMPORT",
    });
  }

  const writer = WRITERS[templateKey];
  const stamp = String(sha256 || "").slice(0, 6) || "local";
  const outcome = {
    inserted: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    batchId: null,
    dryRun,
  };

  const DRY_RUN = Symbol("dry-run");

  try {
    await sequelize.transaction(async (transaction) => {
      outcome.batchId = await createBatch({
        templateKey,
        filename,
        sha256: sha256 || "0".repeat(64),
        mode: dryRun ? "dry_run" : "apply",
        total: analysis.rows.length,
        user,
        transaction,
      });

      let ordinal = 0;
      for (const row of analysis.rows) {
        ordinal += 1;
        row.importBatchId = outcome.batchId;
        const result = await writer({ row, transaction, user, ordinal, stamp });
        outcome[result] += 1;
        if (afterRow) await afterRow({ row, ordinal, transaction });
      }

      await sequelize.query(
        "UPDATE import_batches SET inserted = ?, updated = ?, unchanged = ?, " +
          "skipped = ?, rejected = ?, status = ?, updated_at = NOW() WHERE id = ?",
        {
          replacements: [
            outcome.inserted,
            outcome.updated,
            outcome.unchanged,
            outcome.skipped,
            0,
            dryRun ? "preview" : "applied",
            outcome.batchId,
          ],
          transaction,
        }
      );

      if (!dryRun) {
        await recordAudit({
          userId: user?.id ?? null,
          action: `import.${templateKey}`,
          module: "admin",
          entityType: "import_batch",
          entityId: outcome.batchId,
          description:
            `Imported ${outcome.inserted} new and ${outcome.updated} updated ` +
            `${templateKey} row(s)` + (filename ? ` from ${filename}` : ""),
          metadata: {
            template: templateKey,
            filename,
            sha256,
            rows: analysis.rows.length,
            inserted: outcome.inserted,
            updated: outcome.updated,
            unchanged: outcome.unchanged,
          },
          req,
          transaction,
        });
      }

      if (dryRun) throw DRY_RUN;
    });
  } catch (error) {
    if (error !== DRY_RUN) throw error;
  }

  return { ...outcome, analysis };
}

/** Reject rows as a downloadable CSV (same escaping as the reports export). */
export function rejectsCsv(errors) {
  const rows = errors.map((error) => [
    error.rowNumber,
    error.column || "",
    error.code,
    error.message,
    error.value === undefined ? "" : String(error.value).slice(0, 200),
  ]);
  return toCsv(["row", "column", "code", "message", "value"], rows);
}

export async function listRecentBatches(limit = 10) {
  try {
    return await sequelize.query(
      "SELECT id, template, filename, sha256, mode, total_rows, inserted, updated, " +
        "unchanged, skipped, rejected, status, created_at " +
        "FROM import_batches ORDER BY id DESC LIMIT ?",
      { replacements: [Math.min(50, Math.max(1, Number(limit) || 10))], type: QueryTypes.SELECT }
    );
  } catch {
    // Table absent (migrations not applied): the page still renders.
    return [];
  }
}

/**
 * Converts a batch recipe into a per-sale quantity.
 * NOT used by POS yet: recipe semantics stay as they are until an approved
 * change wires this in. Kept here so the conversion is explicit and testable.
 */
export function recipeDeductionFactor({ quantity, yieldPortions = 1, wastePct = 0 }) {
  const base = Number(quantity);
  // null/undefined = legacy per-sale quantity; an explicit 0 is invalid.
  const portions =
    yieldPortions === undefined || yieldPortions === null ? 1 : Number(yieldPortions);
  const waste = Number(wastePct) || 0;
  if (!Number.isFinite(base) || base < 0 || !Number.isFinite(portions) || portions <= 0) {
    return null;
  }
  return Math.round((base / portions) * (1 + waste / 100) * 1000) / 1000;
}

export default {
  ImportError,
  analyseImport,
  applyImport,
  readinessFor,
  readinessOverview,
  listRecentBatches,
  rejectsCsv,
  recipeDeductionFactor,
};
