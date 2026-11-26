/**
 * Regression tests for the daily document-number counter.
 *
 * `nextDocumentNumber` used to lock a counter row that did not exist yet on the
 * first sale of a business day. Two concurrent transactions took compatible gap
 * locks and deadlocked on the INSERT (ER_LOCK_DEADLOCK), which the retry loop
 * could not recover from inside the caller's transaction. The counter row is now
 * created with `INSERT IGNORE ... last_value = 0` before it is locked.
 *
 * These tests cover the concurrency, the numbering format, and the "no gap"
 * guarantee when a payment or refund transaction rolls back.
 */
import {
  sequelize,
  PosOrder,
  PosReceipt,
  PosRefund,
  PosShift,
  PosDocumentSequence,
  Payment,
  StockMovement,
  Recipe,
  InventoryItem,
  MenuItem,
  Employee,
  User,
  AuditLog,
} from "../models/index.js";
import {
  nextDocumentNumber,
  businessDateStamp,
} from "../services/sequenceService.js";
import { createOrder, recordPayment, refundOrder, openShift } from "../services/posService.js";
import { createItem, saveRecipe } from "../services/inventoryService.js";
import { makePosUser, makeMenuItem } from "./p4-helpers.js";

const RUN_DATE_1 = "2031-06-01";
const RUN_DATE_2 = "2031-06-02";
const RUN_DATE_3 = "2031-06-03";
const TEST_DATES = [RUN_DATE_1, RUN_DATE_2, RUN_DATE_3];

const employeeIds = [];
const userIds = [];
const menuItemIds = [];
const inventoryIds = [];
const orderIds = [];

const suffix = `${Date.now()}`;

let cashier;

function allocate({ scope = "order", date, transaction }) {
  return nextDocumentNumber({ scope, transaction, date });
}

/**
 * Releases the first `pos_document_sequences` statement of each participating
 * transaction at the same moment, so the two callers are genuinely in flight
 * together. Returns a function that restores `sequelize.query`.
 */
function holdFirstCounterStatement() {
  const original = sequelize.query;
  const seen = new Set();
  let waiting = [];

  const barrier = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("counter barrier timed out: only one caller arrived")),
        5000
      );
      waiting.push(() => {
        clearTimeout(timer);
        resolve();
      });
      if (waiting.length === 2) {
        const releases = waiting;
        waiting = [];
        releases.forEach((release) => release());
      }
    });

  sequelize.query = async (sql, options = {}) => {
    if (typeof sql === "string" && /pos_document_sequences/i.test(sql)) {
      const key = options.transaction ?? "no-transaction";
      if (!seen.has(key)) {
        seen.add(key);
        await barrier();
      }
    }
    return original.call(sequelize, sql, options);
  };

  return () => {
    sequelize.query = original;
  };
}

async function allocateInTransaction(options) {
  return sequelize.transaction((transaction) => allocate({ ...options, transaction }));
}

async function clearCounters() {
  await PosDocumentSequence.destroy({ where: { businessDate: TEST_DATES } });
}

async function refundCounterForToday() {
  const row = await PosDocumentSequence.findOne({
    where: { scope: "refund", businessDate: businessDateStamp() },
  });
  return row ? Number(row.lastValue) : 0;
}

async function receiptCounterForToday() {
  const row = await PosDocumentSequence.findOne({
    where: { scope: "receipt", businessDate: businessDateStamp() },
  });
  return row ? Number(row.lastValue) : 0;
}

beforeAll(async () => {
  cashier = await makePosUser({ roleSlug: "cashier", label: "docnum" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id);
  await openShift({ user: cashier.user, openingFloat: 1000 });
  await clearCounters();
});

afterAll(async () => {
  if (orderIds.length) {
    await PosOrder.destroy({ where: { id: orderIds } });
  }
  if (inventoryIds.length) {
    await StockMovement.destroy({ where: { inventoryItemId: inventoryIds } });
    await Recipe.destroy({ where: { inventoryItemId: inventoryIds } });
  }
  if (menuItemIds.length) {
    await Recipe.destroy({ where: { menuItemId: menuItemIds } });
  }
  await PosShift.destroy({ where: { employeeId: cashier.employee.id } });
  await AuditLog.destroy({ where: { userId: userIds } });
  if (employeeIds.length) await Employee.destroy({ where: { id: employeeIds } });
  if (userIds.length) await User.destroy({ where: { id: userIds } });
  if (menuItemIds.length) await MenuItem.destroy({ where: { id: menuItemIds } });
  if (inventoryIds.length) await InventoryItem.destroy({ where: { id: inventoryIds } });
  // Only the synthetic future-dated counters are removed; today's counter must
  // keep advancing for the rest of the suite.
  await clearCounters();
  await sequelize.close();
});

test("two simultaneous first-of-day requests both succeed with unique numbers", async () => {
  const date = new Date("2031-06-01T10:00:00+08:00");
  expect(businessDateStamp(date)).toBe("20310601");

  const release = holdFirstCounterStatement();
  let results;
  try {
    results = await Promise.allSettled([
      allocateInTransaction({ date }),
      allocateInTransaction({ date }),
    ]);
  } finally {
    release();
  }

  const rejected = results.filter((result) => result.status === "rejected");
  expect(rejected.map((result) => result.reason?.message)).toEqual([]);

  const numbers = results.map((result) => result.value);
  expect(numbers.sort()).toEqual(["WF-20310601-0001", "WF-20310601-0002"]);
  expect(new Set(numbers).size).toBe(2);

  const counter = await PosDocumentSequence.findOne({
    where: { scope: "order", businessDate: RUN_DATE_1 },
  });
  expect(counter).toBeTruthy();
  expect(Number(counter.lastValue)).toBe(2);
});

test("two simultaneous sales get distinct order numbers", async () => {
  const menuItem = await makeMenuItem({ price: 250, name: `P4 DocNum Item ${suffix}` });
  menuItemIds.push(menuItem.id);

  const results = await Promise.allSettled([
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "takeaway",
    }),
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "takeaway",
    }),
  ]);

  const rejected = results.filter((result) => result.status === "rejected");
  expect(rejected.map((result) => result.reason?.message)).toEqual([]);

  const orders = results.map((result) => result.value);
  orders.forEach((order) => orderIds.push(order.id));

  const numbers = orders.map((order) => order.orderNo);
  numbers.forEach((number) => expect(number).toMatch(/^WF-\d{8}-\d{4}$/));
  expect(new Set(numbers).size).toBe(2);
  expect(await PosOrder.count({ where: { id: orders.map((order) => order.id) } })).toBe(2);
});

test("a rolled-back allocation consumes no number and leaves no counter row", async () => {
  const date = new Date("2031-06-02T10:00:00+08:00");

  await expect(
    sequelize.transaction(async (transaction) => {
      const number = await allocate({ date, transaction });
      expect(number).toBe("WF-20310602-0001");
      throw new Error("simulated payment failure");
    })
  ).rejects.toThrow("simulated payment failure");

  expect(
    await PosDocumentSequence.count({ where: { businessDate: RUN_DATE_2 } })
  ).toBe(0);

  // The next committed allocation reuses 0001: no gap from the failed attempt.
  expect(await allocateInTransaction({ date })).toBe("WF-20310602-0001");
  expect(await allocateInTransaction({ date })).toBe("WF-20310602-0002");
});

test("numbering format and per-scope sequences are unchanged", async () => {
  const date = new Date("2031-06-03T10:00:00+08:00");

  expect(await allocateInTransaction({ scope: "order", date })).toBe("WF-20310603-0001");
  expect(await allocateInTransaction({ scope: "order", date })).toBe("WF-20310603-0002");
  expect(await allocateInTransaction({ scope: "order", date })).toBe("WF-20310603-0003");
  expect(await allocateInTransaction({ scope: "receipt", date })).toBe("RCPT-20310603-0001");
  expect(await allocateInTransaction({ scope: "refund", date })).toBe("RFND-20310603-0001");
});

test("a payment rolled back by a stock shortage consumes no receipt number", async () => {
  const item = await createItem({
    input: {
      name: `P4 DocNum Short ${suffix}`,
      sku: `P4-DOCNUM-SHORT-${suffix}`,
      unit: "pc",
      quantityOnHand: 1,
      reorderThreshold: 0,
    },
    user: cashier.user,
  });
  inventoryIds.push(item.id);

  const shortMenu = await makeMenuItem({ price: 300, name: `P4 DocNum Short Item ${suffix}` });
  menuItemIds.push(shortMenu.id);
  await saveRecipe({
    menuItemId: shortMenu.id,
    lines: [{ inventoryItemId: item.id, quantity: 2 }],
    user: cashier.user,
  });

  const order = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: shortMenu.id, quantity: 1 }],
    orderType: "takeaway",
  });
  orderIds.push(order.id);

  const receiptsBefore = await receiptCounterForToday();

  await expect(
    recordPayment({
      user: cashier.user,
      orderId: order.id,
      method: "cash",
      amount: Number(order.total),
    })
  ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });

  const stored = await PosOrder.findByPk(order.id);
  expect(stored.status).toBe("open");
  expect(stored.stockDeductedAt).toBeNull();
  expect(await Payment.count({ where: { orderId: order.id } })).toBe(0);
  expect(await PosReceipt.count({ where: { orderId: order.id } })).toBe(0);
  expect(await receiptCounterForToday()).toBe(receiptsBefore);
});

test("one of two simultaneous refunds wins and the refund counter advances once", async () => {
  const menuItem = await makeMenuItem({ price: 200, name: `P4 DocNum Refund Item ${suffix}` });
  menuItemIds.push(menuItem.id);

  const order = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: menuItem.id, quantity: 1 }],
    orderType: "takeaway",
  });
  orderIds.push(order.id);

  await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(order.total),
  });

  const before = await refundCounterForToday();

  const results = await Promise.allSettled([
    refundOrder({ user: cashier.user, orderId: order.id, reason: "Duplicate refund", method: "cash" }),
    refundOrder({ user: cashier.user, orderId: order.id, reason: "Duplicate refund", method: "cash" }),
  ]);

  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  expect(fulfilled).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect(rejected[0].reason).toMatchObject({ code: "ORDER_NOT_PAID" });

  expect(await PosRefund.count({ where: { orderId: order.id } })).toBe(1);
  expect(await refundCounterForToday()).toBe(before + 1);
});
