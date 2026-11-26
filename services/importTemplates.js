/**
 * Business-data import templates.
 *
 * One entry per CSV template in database/imports/templates/. Each entry states
 * the columns, their types and which of them are mandatory, the natural key
 * used for duplicate detection, and the database objects the importer needs
 * before it can run (added by migrations 008–013).
 *
 * `enabled: false` is a deliberate gate, not an oversight: a template whose
 * writes would need a service that does not exist yet must not half-import
 * data. Each disabled entry says exactly what is missing.
 *
 * Verification policy encoded here (and enforced in services/importService.js):
 *   - only VERIFIED_OFFICIAL and VERIFIED_INTERNAL rows may be imported;
 *   - VERIFIED_OFFICIAL requires a source URL and the date it was accessed;
 *   - VERIFIED_INTERNAL requires a source document reference and a named
 *     verifier;
 *   - anything marked EXAMPLE_ONLY, or carrying an EXAMPLE-* identifier, is
 *     rejected so sample rows can never enter the business tables.
 */

export const VERIFICATION_STATUSES = [
  "VERIFIED_OFFICIAL",
  "VERIFIED_INTERNAL",
  "HISTORICAL",
  "THIRD_PARTY",
  "NEEDS_VERIFICATION",
];

export const IMPORTABLE_STATUSES = ["VERIFIED_OFFICIAL", "VERIFIED_INTERNAL"];

export const INVENTORY_UNITS = ["g", "kg", "ml", "l", "pc", "pack", "bottle", "slice"];

const text = (name, options = {}) => ({ name, type: "text", ...options });
const decimal = (name, options = {}) => ({ name, type: "decimal", ...options });
const date = (name, options = {}) => ({ name, type: "date", ...options });
const bool = (name, options = {}) => ({ name, type: "bool", ...options });
const choice = (name, values, options = {}) => ({
  name,
  type: "enum",
  values,
  ...options,
});

const provenance = [
  text("source_url", { max: 255, label: "Source URL" }),
  choice("source_classification", VERIFICATION_STATUSES, { max: 30 }),
  text("source_document_ref", { max: 255 }),
  text("verified_by", { required: true, min: 2, max: 120 }),
  date("date_recorded", { required: true }),
  choice("verification_status", VERIFICATION_STATUSES, {
    required: true,
    max: 30,
  }),
];

const supplierColumns = [
  text("name", { required: true, min: 3, max: 120 }),
  text("contact_person", { max: 120 }),
  text("email", { max: 160 }),
  text("phone", { max: 40 }),
  text("address", { max: 255 }),
  bool("is_active", { default: true }),
  text("notes", { max: 255 }),
  ...provenance,
];

const inventoryColumns = [
  text("sku", { required: true, max: 40, pattern: /^[A-Za-z0-9._-]+$/ }),
  text("name", { required: true, min: 2, max: 120 }),
  choice("unit", INVENTORY_UNITS, { required: true }),
  text("category_name", { max: 80 }),
  text("supplier_name", { max: 120 }),
  decimal("reorder_threshold", { max: 999999999.999, scale: 3 }),
  decimal("unit_cost", { max: 999999.9999, scale: 4 }),
  text("storage_area", { max: 60 }),
  date("expires_at"),
  bool("is_active", { default: true }),
  text("notes", { max: 400 }),
  ...provenance,
];

const menuColumns = [
  text("sku", { required: true, max: 40, pattern: /^[A-Za-z0-9._-]+$/ }),
  text("name", { required: true, min: 2, max: 120 }),
  text("category_name", { required: true, max: 80 }),
  text("description", { max: 400 }),
  decimal("price", { required: true, max: 99999999.99, scale: 2 }),
  bool("is_taxable", { default: true }),
  bool("is_available", { default: true }),
  text("brand", { required: true, max: 120 }),
  text("sales_channel", { max: 60 }),
  text("branch_scope", { max: 120 }),
  text("external_product_id", { max: 80 }),
  date("source_published_on"),
  date("source_accessed_on", { required: true }),
  ...provenance,
  text("notes", { max: 400 }),
];

const openingStockColumns = [
  text("branch", { required: true, max: 120 }),
  text("sku", { required: true, max: 40 }),
  decimal("quantity", { required: true, max: 999999999.999, scale: 3, min: 0 }),
  choice("unit", INVENTORY_UNITS, { required: true }),
  decimal("unit_cost", { max: 999999.9999, scale: 4 }),
  date("counted_on", { required: true }),
  text("source_document_ref", { required: true, max: 255 }),
  text("authorized_verifier", { required: true, min: 2, max: 120 }),
  date("recorded_on", { required: true }),
  date("date_recorded", { required: true }),
  choice("verification_status", ["VERIFIED_INTERNAL"], { required: true }),
  text("lot", { max: 40 }),
  date("expiry"),
  text("notes", { max: 400 }),
];

/**
 * `requires` lists the database objects a template needs. The importer checks
 * them before parsing so it fails with "migrations not applied" instead of a
 * driver error halfway through a transaction.
 */
export const TEMPLATES = {
  suppliers: {
    key: "suppliers",
    label: "Suppliers",
    table: "suppliers",
    enabled: true,
    description:
      "Authorised supplier identities only. Never invent a supplier, a contact or a term.",
    naturalKey: ["name"],
    columns: supplierColumns,
    requires: {
      tables: ["suppliers", "import_batches"],
      columns: {
        suppliers: [
          "source_url",
          "source_classification",
          "source_document_ref",
          "verified_by",
          "date_recorded",
          "verification_status",
        ],
      },
    },
  },

  inventory_items: {
    key: "inventory_items",
    label: "Inventory items",
    table: "inventory_items",
    enabled: true,
    description:
      "Ingredient and supply master data with units and documented costs. Quantities are not set here — opening stock is a separate, counted event.",
    naturalKey: ["sku"],
    columns: inventoryColumns,
    requires: {
      tables: ["inventory_items", "inventory_categories", "import_batches"],
      columns: {
        inventory_items: [
          "source_url",
          "source_classification",
          "source_document_ref",
          "verified_by",
          "date_recorded",
          "verification_status",
        ],
      },
    },
  },

  menu_items: {
    key: "menu_items",
    label: "Menu items",
    table: "menu_items",
    enabled: true,
    description:
      "Wildflour Café + Bakery menu items with published prices. Other Wildflour group brands are rejected by name.",
    naturalKey: ["sku"],
    columns: menuColumns,
    requires: {
      tables: ["menu_items", "menu_categories", "import_batches"],
      columns: {
        menu_items: [
          "source_url",
          "source_classification",
          "source_document_ref",
          "verified_by",
          "date_recorded",
          "verification_status",
        ],
      },
    },
  },

  opening_stock: {
    key: "opening_stock",
    label: "Opening stock",
    table: "opening_stock_batches",
    enabled: true,
    description:
      "One documented physical count per branch and item. Imported once; a second row for the same branch and item is rejected, not merged.",
    naturalKey: ["branch", "sku"],
    columns: openingStockColumns,
    requires: {
      tables: [
        "opening_stock_batches",
        "stock_movements",
        "inventory_items",
        "import_batches",
      ],
      columns: {
        opening_stock_batches: ["branch_code", "inventory_item_id", "batch_no"],
      },
      enumValues: { stock_movements: { type: ["opening"] } },
    },
  },

  ingredients: {
    key: "ingredients",
    label: "Ingredients",
    table: null,
    enabled: false,
    disabledReason:
      "Ingredient master data lives in inventory_items today. The ingredient/unit-conversion mapping (migration 012) has no writer yet, so importing this file would create no record.",
    naturalKey: ["ingredient_code"],
    columns: [],
    requires: { tables: [], columns: {} },
  },

  recipes: {
    key: "recipes",
    label: "Recipes",
    table: null,
    enabled: false,
    disabledReason:
      "Blocked on purpose: recipe yield and waste now have columns (migration 012) but nothing consumes them, and changing recipe semantics would change POS stock deduction. Needs its own approved change.",
    naturalKey: ["menu_sku"],
    columns: [],
    requires: { tables: [], columns: {} },
  },

  recipe_ingredients: {
    key: "recipe_ingredients",
    label: "Recipe ingredients",
    table: null,
    enabled: false,
    disabledReason:
      "Blocked with `recipes`: writing recipe lines without an approved yield/unit policy would alter how payments deduct stock.",
    naturalKey: ["menu_sku", "ingredient_sku"],
    columns: [],
    requires: { tables: [], columns: {} },
  },

  purchase_records: {
    key: "purchase_records",
    label: "Purchase records",
    table: null,
    enabled: false,
    disabledReason:
      "purchase_orders has no model, route or workflow. Receiving is recorded in the app as a stock movement; importing invoices would create rows nothing can read.",
    naturalKey: ["supplier", "invoice_no", "item_sku"],
    columns: [],
    requires: { tables: [], columns: {} },
  },

  physical_counts: {
    key: "physical_counts",
    label: "Physical counts",
    table: null,
    enabled: false,
    disabledReason:
      "inventory_counts has no model or route. A count must be posted through the stock workflow so the variance is calculated by the application, not trusted from a file.",
    naturalKey: ["branch", "count_no", "sku"],
    columns: [],
    requires: { tables: [], columns: {} },
  },
};

export const ENABLED_TEMPLATES = Object.values(TEMPLATES).filter(
  (template) => template.enabled
);

export function templateColumns(templateKey) {
  const template = TEMPLATES[templateKey];
  return template ? template.columns.map((column) => column.name) : [];
}

export function requiredColumns(templateKey) {
  const template = TEMPLATES[templateKey];
  return template
    ? template.columns.filter((column) => column.required).map((column) => column.name)
    : [];
}

export default { TEMPLATES, ENABLED_TEMPLATES };
