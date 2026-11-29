import { DataTypes } from "sequelize";
import {
  sequelize,
  PosOrder,
  PosShift,
  Payment,
  MenuItem,
  Setting,
  PosReceipt,
  PosRefund,
  PosDocumentSequence,
} from "../models/index.js";
import { up as migrationUp } from "../database/migrations/005-pos.js";
import { migrationStatus } from "../database/runner.js";
import { makeEmployee } from "./p3-helpers.js";
import { cleanupPosFixtures, makeMenuItem } from "./p4-helpers.js";

const employeeIds = [];
const menuItemIds = [];

async function columns(table) {
  return sequelize.getQueryInterface().describeTable(table);
}

async function indexes(table) {
  return sequelize.query(
    "SELECT index_name AS name, non_unique AS nonUnique, " +
      "GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns " +
      "FROM information_schema.statistics " +
      "WHERE table_schema = DATABASE() AND table_name = ? GROUP BY index_name, non_unique",
    { replacements: [table], type: "SELECT" }
  );
}

afterAll(async () => {
  await cleanupPosFixtures({ employeeIds, userIds: [], menuItemIds });
  await sequelize.close();
});

test("005 created every POS table and extension without dropping baseline tables", async () => {
  const tables = (await sequelize.getQueryInterface().showAllTables()).map((entry) =>
    (typeof entry === "string" ? entry : entry.table_name).toLowerCase()
  );

  for (const table of [
    "pos_orders",
    "pos_order_items",
    "payments",
    "pos_shifts",
    "pos_receipts",
    "pos_refunds",
    "pos_document_sequences",
    "menu_items",
    "reservations",
    "employees",
  ]) {
    expect(tables).toContain(table);
  }

  expect(await PosDocumentSequence.count()).toBeGreaterThanOrEqual(0);
  expect(PosReceipt).toBeTruthy();
  expect(PosRefund).toBeTruthy();
});

test("the POS columns used by the services exist", async () => {
  const orderColumns = await columns("pos_orders");
  for (const column of [
    "discount_status",
    "discount_reference",
    "discount_holder_name",
    "discount_approved_by",
    "discount_approved_at",
    "voided_by",
    "active_reservation_key",
  ]) {
    expect(orderColumns[column]).toBeTruthy();
  }

  const shiftColumns = await columns("pos_shifts");
  for (const column of ["terminal", "variance", "closed_by"]) {
    expect(shiftColumns[column]).toBeTruthy();
  }

  const paymentColumns = await columns("payments");
  for (const column of ["paid_at", "shift_id", "request_key"]) {
    expect(paymentColumns[column]).toBeTruthy();
  }

  const itemColumns = await columns("pos_order_items");
  expect(itemColumns.is_taxable).toBeTruthy();

  const menuColumns = await columns("menu_items");
  expect(menuColumns.is_taxable).toBeTruthy();

  const receiptColumns = await columns("pos_receipts");
  expect(receiptColumns.receipt_no).toBeTruthy();
  expect(receiptColumns.lines).toBeTruthy();
  expect(receiptColumns.payments).toBeTruthy();
});

test("uniqueness guards exist for numbering, payments, shifts and reservations", async () => {
  const expectations = {
    pos_orders: ["order_no"],
    pos_receipts: ["receipt_no", "order_id"],
    pos_refunds: ["refund_no"],
    payments: ["request_key"],
  };

  for (const [table, names] of Object.entries(expectations)) {
    const rows = await indexes(table);
    for (const name of names) {
      const row = rows.find((entry) => String(entry.columns) === name);
      expect({ table, name, unique: row ? Number(row.nonUnique) : null }).toEqual({
        table,
        name,
        unique: 0,
      });
    }

    // The one-open-shift-per-terminal guard is a UNIQUE index over an
    // expression rather than a stored generated column, because TiDB cannot add
    // generated columns through ALTER TABLE. The guarantee is unchanged.
    const shiftIndexes = await indexes("pos_shifts");
    const openGuard = shiftIndexes.find(
      (entry) => String(entry.name) === "pos_shifts_open_terminal_unique"
    );
    expect({
      name: "pos_shifts_open_terminal_unique",
      unique: openGuard ? Number(openGuard.nonUnique) : null,
    }).toEqual({ name: "pos_shifts_open_terminal_unique", unique: 0 });
  }

  const orderIndexes = await indexes("pos_orders");
  const reservationGuard = orderIndexes.find(
    (entry) => String(entry.columns) === "active_reservation_key"
  );
  expect(reservationGuard).toBeTruthy();
  expect(Number(reservationGuard.nonUnique)).toBe(0);
});

test("the settings row for the terminal exists and existing prices stayed VAT-inclusive", async () => {
  const terminal = await Setting.findOne({ where: { key: "pos_terminal_id" } });
  expect(terminal).toBeTruthy();
  expect(terminal.value).toBe("POS-1");

  const footer = await Setting.findOne({ where: { key: "pos_receipt_footer" } });
  expect(footer).toBeTruthy();
  expect(footer.value).toContain("internal sales receipt");

  const items = await MenuItem.findAll();
  expect(items.every((item) => item.isTaxable === true)).toBe(true);

  const fixture = await makeMenuItem({ price: 1120 });
  menuItemIds.push(fixture.id);
  const stored = await MenuItem.findByPk(fixture.id);
  expect(stored.isTaxable).toBe(true);
});

test("migration 005 is re-runnable without duplicating columns, indexes or settings", async () => {
  const beforeSettings = await Setting.count();
  const beforeOrderColumns = Object.keys(await columns("pos_orders")).sort();

  await migrationUp({ queryInterface: sequelize.getQueryInterface(), DataTypes, sequelize });
  await migrationUp({ queryInterface: sequelize.getQueryInterface(), DataTypes, sequelize });

  expect(Object.keys(await columns("pos_orders")).sort()).toEqual(beforeOrderColumns);
  expect(await Setting.count()).toBe(beforeSettings);

  const rows = await indexes("pos_orders");
  const guardRows = rows.filter((entry) => String(entry.columns) === "active_reservation_key");
  expect(guardRows).toHaveLength(1);

  const status = await migrationStatus();
  expect(status.pending).toEqual([]);
  expect(status.applied.map((row) => row.name)).toContain("005-pos.js");
});

test("the database refuses two open shifts on the same terminal", async () => {
  const first = await makeEmployee({ label: "migshift1" });
  const second = await makeEmployee({ label: "migshift2" });
  employeeIds.push(first.id, second.id);

  const terminal = `MIG-${Date.now()}`;
  await PosShift.create({
    employeeId: first.id,
    terminal,
    openedAt: new Date(),
    openingFloat: 0,
    status: "open",
  });

  await expect(
    PosShift.create({
      employeeId: second.id,
      terminal,
      openedAt: new Date(),
      openingFloat: 0,
      status: "open",
    })
  ).rejects.toThrow();

  expect(await PosShift.count({ where: { terminal, status: "open" } })).toBe(1);
});

test("the database refuses two active orders for one reservation", async () => {
  const employee = await makeEmployee({ label: "migres" });
  employeeIds.push(employee.id);

  const key = Math.floor(Date.now() / 1000);
  await PosOrder.create({
    orderNo: `MIG-A-${key}`,
    orderType: "dine_in",
    status: "open",
    cashierEmployeeId: employee.id,
    subtotal: 0,
    total: 0,
    activeReservationKey: 987654,
  });

  await expect(
    PosOrder.create({
      orderNo: `MIG-B-${key}`,
      orderType: "dine_in",
      status: "open",
      cashierEmployeeId: employee.id,
      subtotal: 0,
      total: 0,
      activeReservationKey: 987654,
    })
  ).rejects.toThrow();
});

test("the database refuses duplicate order numbers and duplicate payment request keys", async () => {
  const employee = await makeEmployee({ label: "migdup" });
  employeeIds.push(employee.id);
  const orderNo = `MIG-D-${Date.now()}`;

  const order = await PosOrder.create({
    orderNo,
    orderType: "takeaway",
    status: "open",
    cashierEmployeeId: employee.id,
    subtotal: 0,
    total: 0,
  });

  await expect(
    PosOrder.create({
      orderNo,
      orderType: "takeaway",
      status: "open",
      cashierEmployeeId: employee.id,
      subtotal: 0,
      total: 0,
    })
  ).rejects.toThrow();

  const key = `mig-key-${Date.now()}`;
  await Payment.create({
    orderId: order.id,
    method: "cash",
    amount: 1,
    status: "recorded",
    requestKey: key,
  });

  await expect(
    Payment.create({
      orderId: order.id,
      method: "cash",
      amount: 1,
      status: "recorded",
      requestKey: key,
    })
  ).rejects.toThrow();
});

test("the role matrix owns POS permissions without duplicate rows", async () => {
  const rows = await sequelize.query(
    "SELECT COUNT(*) AS total FROM role_permissions",
    { type: "SELECT" }
  );
  // 22 from consolidation + payroll x2 + kitchen x4 (Admin, HR Staff, POS Staff, Kitchen Staff).
  expect(Number(rows[0].total)).toBe(28);

  const posRows = await sequelize.query(
    "SELECT COUNT(*) AS total FROM role_permissions WHERE module = 'pos'",
    { type: "SELECT" }
  );
  expect(Number(posRows[0].total)).toBe(4);
});

test("a priced menu item is readable by the POS after migration", async () => {
  const item = await makeMenuItem({ price: 895, taxable: false });
  menuItemIds.push(item.id);
  const stored = await MenuItem.findByPk(item.id);
  expect(Number(stored.price)).toBe(895);
  expect(stored.isTaxable).toBe(false);
});
