/**
 * P8 — Admin-only business-data import.
 *
 * These tests run against the disposable test database, which has migrations
 * 001–013 applied. They never touch the development database.
 */
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import {
  sequelize,
  User,
  Supplier,
  InventoryItem,
  MenuItem,
  MenuCategory,
  StockMovement,
  AuditLog,
} from "../models/index.js";
import { createTestUser, login, csrfFrom, uniqueEmail } from "./helpers.js";
import {
  applyImport,
  recipeDeductionFactor,
} from "../services/importService.js";
import { TEMPLATES } from "../services/importTemplates.js";

const stamp = Date.now().toString().slice(-7);
const createdUserIds = [];
const supplierNames = [];
const itemSkus = [];
const menuSkus = [];
const batchIds = [];

let adminAgent;
let staffAgent;
let menuCategory;

const SUPPLIER_HEADER =
  "name,contact_person,email,phone,address,is_active,source_url,source_classification," +
  "source_document_ref,verified_by,date_recorded,verification_status,notes";
const INVENTORY_HEADER =
  "sku,name,unit,category_name,supplier_name,reorder_threshold,unit_cost,storage_area," +
  "expires_at,is_active,source_url,source_classification,source_document_ref,verified_by," +
  "date_recorded,verification_status,notes";
const MENU_HEADER =
  "sku,name,category_name,description,price,is_taxable,is_available,brand,sales_channel," +
  "branch_scope,external_product_id,source_url,source_classification,source_published_on," +
  "source_accessed_on,source_document_ref,verified_by,date_recorded,verification_status,notes";
const OPENING_HEADER =
  "branch,sku,quantity,unit,unit_cost,counted_on,source_document_ref,authorized_verifier," +
  "recorded_on,date_recorded,verification_status,lot,expiry,notes";

/** RFC 4180 quoting — "BGC, Taguig" contains a comma and must be quoted. */
function csvLine(values) {
  return values
    .map((value) => {
      const text = String(value ?? "");
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(",");
}

function supplierCsv(rows) {
  return [SUPPLIER_HEADER, ...rows].join("\n");
}

function supplierRow(name, overrides = {}) {
  const values = {
    name,
    contact: "Ana Cruz",
    email: "ana@example.invalid",
    phone: "+63 900 000 0000",
    address: "Example Street",
    active: "1",
    url: "",
    classification: "VERIFIED_INTERNAL",
    document: "ACC-2026-001",
    verifier: "Operations Manager",
    recorded: "2026-11-27",
    status: "VERIFIED_INTERNAL",
    notes: "",
    ...overrides,
  };
  return csvLine([
    values.name,
    values.contact,
    values.email,
    values.phone,
    values.address,
    values.active,
    values.url,
    values.classification,
    values.document,
    values.verifier,
    values.recorded,
    values.status,
    values.notes,
  ]);
}

async function postPreview(agent, template, csv, filename = "p8-import.csv") {
  const { token } = await csrfFrom(agent, "/admin/imports");
  return agent
    .post("/admin/imports/preview")
    .type("form")
    .send({ _csrf: token, template, csv, filename });
}

async function postApply(agent, batchId, { mode = "dry_run", confirm = "" } = {}) {
  const { token } = await csrfFrom(agent, "/admin/imports");
  return agent
    .post(`/admin/imports/${batchId}/apply`)
    .type("form")
    .send({ _csrf: token, mode, confirm });
}

function batchIdFrom(html) {
  const match = String(html).match(
    /\/admin\/imports\/([0-9a-f-]{36})\/(?:apply|rejects\.csv)/
  );
  if (!match) throw new Error("Could not find the staged batch id in the preview page");
  return match[1];
}

beforeAll(async () => {
  adminAgent = request.agent(app);
  expect(
    (await login(adminAgent, config.admin.email, config.admin.password)).status
  ).toBe(302);

  const email = uniqueEmail("p8.inventory");
  const staff = await createTestUser({
    email,
    roleSlug: "inventory_staff",
    name: "P8 Inventory",
  });
  createdUserIds.push(staff.id);
  staffAgent = request.agent(app);
  expect((await login(staffAgent, email, "Test#12345")).status).toBe(302);

  menuCategory = await MenuCategory.create({
    name: `P8 Category ${stamp}`,
    description: "Test fixture for the import suite",
    sortOrder: 99,
    isActive: true,
  });
});

afterAll(async () => {
  // Batches are removed by filename prefix so nothing left by a failed run
  // can influence the next one.
  await AuditLog.destroy({ where: { entityType: "import_batch" } });
  await sequelize.query("DELETE FROM import_batches WHERE filename LIKE 'p8-%'");
  if (supplierNames.length) {
    await Supplier.destroy({ where: { name: supplierNames } });
  }
  if (itemSkus.length) {
    await StockMovement.destroy({ where: { inventoryItemId: null } }).catch(() => {});
    await sequelize.query("DELETE FROM stock_movements WHERE reference_type = 'opening_stock'");
    await sequelize.query("DELETE FROM opening_stock_batches");
    await InventoryItem.destroy({ where: { sku: itemSkus } });
  }
  if (menuSkus.length) {
    await MenuItem.destroy({ where: { sku: menuSkus } });
  }
  if (menuCategory) await menuCategory.destroy();
  if (createdUserIds.length) {
    await AuditLog.destroy({ where: { userId: createdUserIds } });
    await User.destroy({ where: { id: createdUserIds } });
  }
  await sequelize.close();
});

/* ── authorization ────────────────────────────────────────────────────────── */

test("anonymous visitors are sent to the sign-in page", async () => {
  const response = await request(app).get("/admin/imports");
  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/login");
});

test("non-Admin roles are refused on every import route", async () => {
  const page = await staffAgent.get("/admin/imports");
  expect(page.status).toBe(403);

  const preview = await staffAgent
    .post("/admin/imports/preview")
    .type("form")
    .send({ template: "suppliers", csv: supplierCsv([]) });
  expect(preview.status).toBe(403);

  const apply = await staffAgent
    .post("/admin/imports/00000000-0000-0000-0000-000000000000/apply")
    .type("form")
    .send({ mode: "apply", confirm: "IMPORT" });
  expect(apply.status).toBe(403);
});

test("the Admin import screen renders with template readiness", async () => {
  const response = await adminAgent.get("/admin/imports");
  expect(response.status).toBe(200);
  expect(response.text).toContain("Business data import");
  expect(response.text).toContain("Template readiness");
  // The provenance tables exist in the test database, so enabled templates run.
  expect(response.text).toContain("Suppliers");
});

/* ── template contract ────────────────────────────────────────────────────── */

test("every enabled template matches its shipped CSV header exactly", async () => {
  for (const template of Object.values(TEMPLATES).filter((entry) => entry.enabled)) {
    const file = path.join(
      process.cwd(),
      "database",
      "imports",
      "templates",
      `${template.key}.csv`
    );
    const header = fs.readFileSync(file, "utf8").split(/\r?\n/)[0];
    const csvColumns = header.split(",").map((name) => name.trim()).sort();
    const registryColumns = template.columns.map((column) => column.name).sort();
    expect({ template: template.key, columns: csvColumns }).toEqual({
      template: template.key,
      columns: registryColumns,
    });
  }
});

/* ── dry run and preview ──────────────────────────────────────────────────── */

test("a valid file previews as inserts without writing anything", async () => {
  const name = `P8 Supplier Alpha ${stamp}`;
  supplierNames.push(name);

  const response = await postPreview(
    adminAgent,
    "suppliers",
    supplierCsv([supplierRow(name)])
  );

  expect(response.status).toBe(200);
  expect(response.text).toContain("Validation summary");
  expect(response.text).toContain("No blocking error");
  expect(await Supplier.count({ where: { name } })).toBe(0);
});

test("a dry run reports the real counts and rolls the batch back", async () => {
  const name = `P8 Supplier Dry ${stamp}`;
  supplierNames.push(name);

  const filename = `p8-dry-${stamp}.csv`;
  const preview = await postPreview(
    adminAgent,
    "suppliers",
    supplierCsv([supplierRow(name)]),
    filename
  );
  const batchId = batchIdFrom(preview.text);

  const response = await postApply(adminAgent, batchId, { mode: "dry_run" });
  expect(response.status).toBe(302);

  const follow = await adminAgent.get("/admin/imports");
  expect(follow.text).toContain("Dry run complete");
  expect(follow.text).toContain("1 inserted");

  expect(await Supplier.count({ where: { name } })).toBe(0);
  const batches = await sequelize.query(
    "SELECT id FROM import_batches WHERE filename = ?",
    { type: "SELECT", replacements: [filename] }
  );
  expect(batches).toHaveLength(0);
});

test("applying without the typed confirmation is refused", async () => {
  const name = `P8 Supplier Unconfirmed ${stamp}`;
  supplierNames.push(name);

  const preview = await postPreview(
    adminAgent,
    "suppliers",
    supplierCsv([supplierRow(name)])
  );
  const response = await postApply(adminAgent, batchIdFrom(preview.text), {
    mode: "apply",
    confirm: "yes",
  });

  expect(response.status).toBe(302);
  expect(await Supplier.count({ where: { name } })).toBe(0);
});

/* ── apply, provenance and audit ──────────────────────────────────────────── */

test("applying writes the rows with provenance and an audit entry holding the file hash", async () => {
  const name = `P8 Supplier Applied ${stamp}`;
  supplierNames.push(name);

  const csv = supplierCsv([
    supplierRow(name, { document: "ACC-2026-777", verifier: "Ana Cruz" }),
  ]);
  const preview = await postPreview(adminAgent, "suppliers", csv, "p8-suppliers.csv");
  const batchId = batchIdFrom(preview.text);
  const response = await postApply(adminAgent, batchId, {
    mode: "apply",
    confirm: "IMPORT",
  });
  expect(response.status).toBe(302);

  const supplier = await Supplier.findOne({ where: { name } });
  expect(supplier).not.toBeNull();
  expect(supplier.verificationStatus).toBe("VERIFIED_INTERNAL");
  expect(supplier.sourceDocumentRef).toBe("ACC-2026-777");
  expect(supplier.verifiedBy).toBe("Ana Cruz");
  expect(String(supplier.dateRecorded)).toBe("2026-11-27");

  const batches = await sequelize.query(
    "SELECT id, sha256, status, inserted FROM import_batches WHERE filename = 'p8-suppliers.csv' ORDER BY id DESC LIMIT 1",
    { type: "SELECT" }
  );
  expect(batches).toHaveLength(1);
  expect(batches[0].status).toBe("applied");
  expect(Number(batches[0].inserted)).toBe(1);
  expect(batches[0].sha256).toMatch(/^[0-9a-f]{64}$/);
  batchIds.push(Number(batches[0].id));

  const audit = await AuditLog.findOne({
    where: { action: "import.suppliers", entityType: "import_batch" },
    order: [["id", "DESC"]],
  });
  expect(audit).not.toBeNull();
  expect(audit.metadata.sha256).toBe(batches[0].sha256);
  expect(audit.metadata.inserted).toBe(1);
});

test("re-importing the same file changes nothing", async () => {
  const name = `P8 Supplier Applied ${stamp}`;
  const csv = supplierCsv([
    supplierRow(name, { document: "ACC-2026-777", verifier: "Ana Cruz" }),
  ]);

  const preview = await postPreview(adminAgent, "suppliers", csv);
  await postApply(adminAgent, batchIdFrom(preview.text), {
    mode: "apply",
    confirm: "IMPORT",
  });

  const rows = await sequelize.query(
    "SELECT inserted, updated, unchanged FROM import_batches ORDER BY id DESC LIMIT 1",
    { type: "SELECT" }
  );
  expect(Number(rows[0].inserted)).toBe(0);
  expect(Number(rows[0].unchanged)).toBe(1);
  expect(await Supplier.count({ where: { name } })).toBe(1);
});

/* ── rejection rules ──────────────────────────────────────────────────────── */

test("template example rows are always rejected", async () => {
  const response = await postPreview(
    adminAgent,
    "suppliers",
    supplierCsv([
      supplierRow("EXAMPLE SUPPLIER ONE - replace with an authorized supplier"),
    ])
  );

  expect(response.status).toBe(200);
  expect(response.text).toContain("EXAMPLE_ROW");
  expect(response.text).toContain("Errors — nothing can be imported");
});

test("invalid rows block the whole file and the rejects CSV lists them", async () => {
  const good = `P8 Supplier Good ${stamp}`;
  supplierNames.push(good);

  const csv = supplierCsv([
    supplierRow(good),
    supplierRow(`P8 Supplier NoVerifier ${stamp}`, { verifier: "" }),
  ]);

  const preview = await postPreview(adminAgent, "suppliers", csv);
  expect(preview.status).toBe(200);
  expect(preview.text).toContain("MISSING_VERIFIER");

  const batchId = batchIdFrom(preview.text);
  const rejects = await adminAgent.get(`/admin/imports/${batchId}/rejects.csv`);
  expect(rejects.status).toBe(200);
  expect(rejects.headers["content-type"]).toContain("text/csv");
  expect(rejects.text).toContain("MISSING_VERIFIER");

  // A blocked file cannot be applied, so the valid row was never written.
  expect(await Supplier.count({ where: { name: good } })).toBe(0);
});

test("a VERIFIED_INTERNAL row without a source document is rejected", async () => {
  const response = await postPreview(
    adminAgent,
    "suppliers",
    supplierCsv([supplierRow(`P8 Supplier NoDoc ${stamp}`, { document: "" })])
  );
  expect(response.text).toContain("MISSING_SOURCE");
});

test("duplicate rows inside one file are rejected", async () => {
  const name = `P8 Supplier Twice ${stamp}`;
  supplierNames.push(name);
  const response = await postPreview(
    adminAgent,
    "suppliers",
    supplierCsv([supplierRow(name), supplierRow(name)])
  );
  expect(response.text).toContain("DUPLICATE_IN_FILE");
});

test("menu items from another Wildflour brand are rejected", async () => {
  const sku = `P8-MENU-FOREIGN-${stamp}`;
  menuSkus.push(sku);
  const csv = [
    MENU_HEADER,
    csvLine([
      sku,
      "Foreign brand probe item",
      menuCategory.name,
      "",
      "299.00",
      "1",
      "1",
      "Little Flour Cafe",
      "Dine-in",
      "BGC Taguig",
      "",
      "https://wildflour.com.ph/example",
      "VERIFIED_OFFICIAL",
      "",
      "2026-11-27",
      "",
      "Ops Manager",
      "2026-11-27",
      "VERIFIED_OFFICIAL",
      "",
    ]),
  ].join("\n");

  const response = await postPreview(adminAgent, "menu_items", csv);
  expect(response.text).toContain("FOREIGN_BRAND");
});

/* ── atomicity ────────────────────────────────────────────────────────────── */

test("a failure while writing rows rolls the entire batch back", async () => {
  const name = `P8 Supplier Rollback ${stamp}`;
  supplierNames.push(name);

  const csv = supplierCsv([supplierRow(name, { document: "ACC-ROLLBACK" })]);

  await expect(
    applyImport({
      templateKey: "suppliers",
      text: csv,
      user: { id: 1 },
      filename: "p8-rollback.csv",
      sha256: "a".repeat(64),
      dryRun: false,
      afterRow: async ({ ordinal }) => {
        if (ordinal === 1) throw new Error("forced mid-batch failure");
      },
    })
  ).rejects.toThrow("forced mid-batch failure");

  expect(await Supplier.count({ where: { name } })).toBe(0);
  const batches = await sequelize.query(
    "SELECT id FROM import_batches WHERE filename = 'p8-rollback.csv'",
    { type: "SELECT" }
  );
  expect(batches).toHaveLength(0);
});

/* ── opening stock one-time guard ─────────────────────────────────────────── */

test("opening stock is recorded once per branch and item", async () => {
  const supplierName = `P8 Supplier Opening ${stamp}`;
  supplierNames.push(supplierName);
  const sku = `P8-INV-OPENING-${stamp}`;
  itemSkus.push(sku);

  // 1. the item must exist first
  const itemCsv = [
    INVENTORY_HEADER,
    csvLine([sku, "Bread flour", "kg", "", supplierName, "5.000", "120.5000", "Dry store", "", "1", "", "VERIFIED_INTERNAL", "MASTER-1", "Ops Manager", "2026-11-27", "VERIFIED_INTERNAL", ""]),
  ].join("\n");
  // the supplier must exist too: import it first
  const supplierPreview = await postPreview(
    adminAgent,
    "suppliers",
    supplierCsv([supplierRow(supplierName)])
  );
  await postApply(adminAgent, batchIdFrom(supplierPreview.text), {
    mode: "apply",
    confirm: "IMPORT",
  });

  const itemPreview = await postPreview(adminAgent, "inventory_items", itemCsv);
  const itemApply = await postApply(adminAgent, batchIdFrom(itemPreview.text), {
    mode: "apply",
    confirm: "IMPORT",
  });
  expect(itemApply.status).toBe(302);

  const item = await InventoryItem.findOne({ where: { sku } });
  expect(item).not.toBeNull();
  expect(Number(item.quantityOnHand)).toBe(0); // master data never sets a balance
  expect(item.verificationStatus).toBe("VERIFIED_INTERNAL");
  expect(item.isSampleData).toBe(false);

  // 2. record the opening balance
  const openingCsv = [
    OPENING_HEADER,
    csvLine([
      config.brand.branch,
      sku,
      "12.000",
      "kg",
      "120.5000",
      "2026-11-27",
      "COUNT-2026-11-27",
      "Ops Manager",
      "2026-11-27",
      "2026-11-27",
      "VERIFIED_INTERNAL",
      "",
      "",
      "",
    ]),
  ].join("\n");

  const openingPreview = await postPreview(adminAgent, "opening_stock", openingCsv);
  expect(openingPreview.text).toContain("No blocking error");
  await postApply(adminAgent, batchIdFrom(openingPreview.text), {
    mode: "apply",
    confirm: "IMPORT",
  });

  await item.reload();
  expect(Number(item.quantityOnHand)).toBe(12);
  expect(Number(item.unitCost)).toBe(120.5);

  const movements = await StockMovement.findAll({
    where: { inventoryItemId: item.id },
  });
  expect(movements).toHaveLength(1);
  expect(movements[0].type).toBe("opening");
  expect(movements[0].referenceType).toBe("opening_stock");
  expect(Number(movements[0].quantityDelta)).toBe(12);

  // 3. a second opening balance for the same branch and item is refused
  const again = await postPreview(adminAgent, "opening_stock", openingCsv);
  expect(again.text).toContain("OPENING_ALREADY_RECORDED");

  await item.reload();
  expect(Number(item.quantityOnHand)).toBe(12);
});

/* ── recipe factor is explicit and not wired into POS ─────────────────────── */

test("a batch recipe converts to a per-sale quantity without changing POS behaviour", () => {
  expect(recipeDeductionFactor({ quantity: 20, yieldPortions: 12 })).toBe(1.667);
  expect(
    recipeDeductionFactor({ quantity: 20, yieldPortions: 12, wastePct: 5 })
  ).toBe(1.75);
  // No yield recorded = legacy semantics: quantity is already per sale.
  expect(recipeDeductionFactor({ quantity: 0.25 })).toBe(0.25);
  expect(recipeDeductionFactor({ quantity: 1, yieldPortions: 0 })).toBeNull();
});
