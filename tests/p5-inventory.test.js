import request from "supertest";
import app from "../index.js";
import {
  sequelize,
  InventoryItem,
  InventoryCategory,
  Supplier,
  Recipe,
  StockMovement,
  PosOrder,
  Payment,
  MenuItem,
  User,
  Employee,
  AuditLog,
  Role,
} from "../models/index.js";
import {
  createItem,
  recordMovement,
  saveRecipe,
  inventorySummary,
} from "../services/inventoryService.js";
import { createOrder, recordPayment, refundOrder } from "../services/posService.js";
import { createTestUser, login, csrfFrom, uniqueEmail } from "./helpers.js";
import {
  makePosUser,
  makePlainUser,
  makeMenuItem,
  openShiftFor,
} from "./p4-helpers.js";

const suffix = `${Date.now()}`;
const inventoryIds = [];
const menuItemIds = [];
const userIds = [];
const employeeIds = [];

let cashier;
let admin;
let inventoryUser;
let inventoryEmployee;
let item;
let menuItem;
let order;

function trackItem(created) {
  inventoryIds.push(created.id);
  return created;
}

function trackMenu(created) {
  menuItemIds.push(created.id);
  return created;
}

beforeAll(async () => {
  cashier = await makePosUser({ roleSlug: "cashier", label: "inv" });
  admin = await makePlainUser({ roleSlug: "administrator" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id, admin.user.id);
  await openShiftFor(cashier.user, 0);

  menuItem = trackMenu(await makeMenuItem({ price: 500, name: `P5 Recipe Item ${suffix}` }));
  item = trackItem(
    await createItem({
      input: {
        name: `P5 Flour ${suffix}`,
        sku: `P5-FLOUR-${suffix}`,
        unit: "g",
        quantityOnHand: 100,
        reorderThreshold: 20,
        unitCost: 0.05,
      },
      user: admin.user,
    })
  );
  await saveRecipe({
    menuItemId: menuItem.id,
    lines: [{ inventoryItemId: item.id, quantity: 2 }],
    user: admin.user,
  });

  inventoryEmployee = await Employee.create({
    employeeNo: `P5-${suffix}`,
    firstName: "P5",
    lastName: "Inventory",
    status: "active",
  });
  inventoryUser = await createTestUser({
    email: uniqueEmail("p5.inventory"),
    roleSlug: "inventory_staff",
    name: "P5 Inventory Staff",
  });
  await inventoryUser.update({ employeeId: inventoryEmployee.id });
  employeeIds.push(inventoryEmployee.id);
  userIds.push(inventoryUser.id);
});

afterAll(async () => {
  const orders = await PosOrder.findAll({
    where: { cashierEmployeeId: cashier.employee.id },
    attributes: ["id"],
  });
  const orderIds = orders.map((row) => row.id);
  if (orderIds.length) await PosOrder.destroy({ where: { id: orderIds } });
  if (inventoryIds.length) {
    await StockMovement.destroy({ where: { inventoryItemId: inventoryIds } });
    await Recipe.destroy({ where: { inventoryItemId: inventoryIds } });
  }
  if (menuItemIds.length) await Recipe.destroy({ where: { menuItemId: menuItemIds } });
  if (orderIds.length) {
    await StockMovement.destroy({
      where: { referenceType: "pos_order", referenceId: orderIds },
    });
    await StockMovement.destroy({
      where: { referenceType: "pos_order_refund", referenceId: orderIds },
    });
  }
  await sequelize.query(
    `DELETE FROM pos_shifts WHERE employee_id = ${Number(cashier.employee.id)}`
  );
  if (userIds.length) await AuditLog.destroy({ where: { userId: userIds } });
  if (employeeIds.length) await Employee.destroy({ where: { id: employeeIds } });
  if (userIds.length) await User.destroy({ where: { id: userIds } });
  if (menuItemIds.length) await MenuItem.destroy({ where: { id: menuItemIds } });
  if (inventoryIds.length) await InventoryItem.destroy({ where: { id: inventoryIds } });
  await sequelize.close();
});

test("stock-in, issue and adjustment write an append-only ledger with balances", async () => {
  const receive = await recordMovement({
    id: item.id,
    type: "receive",
    quantity: 10,
    unitCost: 0.06,
    reason: "Delivery",
    user: admin.user,
  });
  expect(Number(receive.balance)).toBe(110);

  const issue = await recordMovement({
    id: item.id,
    type: "issue",
    quantity: 5,
    reason: "Issued to kitchen",
    user: admin.user,
  });
  expect(Number(issue.balance)).toBe(105);

  const adjust = await recordMovement({
    id: item.id,
    type: "adjustment",
    quantity: -3,
    reason: "Count correction",
    user: admin.user,
  });
  expect(Number(adjust.balance)).toBe(102);

  const stored = await InventoryItem.findByPk(item.id);
  expect(Number(stored.quantityOnHand)).toBe(102);

  const movements = await StockMovement.findAll({
    where: { inventoryItemId: item.id },
    order: [["id", "ASC"]],
  });
  // Opening balance + three manual movements.
  expect(movements).toHaveLength(4);
  expect(movements.map((row) => row.type)).toEqual([
    "receive",
    "receive",
    "issue",
    "adjustment",
  ]);
  expect(Number(movements[movements.length - 1].balanceAfter)).toBe(102);
});

test("a stock-out below zero is refused and no ledger row is written", async () => {
  const before = await InventoryItem.findByPk(item.id);
  const rowsBefore = await StockMovement.count({ where: { inventoryItemId: item.id } });

  await expect(
    recordMovement({
      id: item.id,
      type: "issue",
      quantity: 99999,
      reason: "Impossible issue",
      user: admin.user,
    })
  ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK", status: 409 });

  const after = await InventoryItem.findByPk(item.id);
  expect(Number(after.quantityOnHand)).toBe(Number(before.quantityOnHand));
  expect(await StockMovement.count({ where: { inventoryItemId: item.id } })).toBe(rowsBefore);
});

test("a paid order deducts recipe quantities exactly once and records the sale", async () => {
  order = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: menuItem.id, quantity: 3 }],
    orderType: "takeaway",
  });
  const before = await InventoryItem.findByPk(item.id);
  const requestKey = `p5-pay-${suffix}`;

  const paid = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(order.total),
    tendered: Number(order.total),
    requestKey,
  });
  expect(paid.order.status).toBe("paid");

  const after = await InventoryItem.findByPk(item.id);
  expect(Number(after.quantityOnHand)).toBe(Number(before.quantityOnHand) - 6);

  const saleRows = await StockMovement.findAll({
    where: { type: "sale", referenceType: "pos_order", referenceId: order.id },
  });
  expect(saleRows).toHaveLength(1);
  expect(Number(saleRows[0].quantityDelta)).toBe(-6);

  const repeated = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(order.total),
    requestKey,
  });
  expect(repeated.duplicate).toBe(true);

  const unchanged = await InventoryItem.findByPk(item.id);
  expect(Number(unchanged.quantityOnHand)).toBe(Number(after.quantityOnHand));
  expect(await Payment.count({ where: { orderId: order.id } })).toBe(1);

  const paidOrder = await PosOrder.findByPk(order.id);
  expect(paidOrder.stockDeductedAt).toBeTruthy();
});

test("a refund restores the same quantities once and keeps both ledger entries", async () => {
  const before = await InventoryItem.findByPk(item.id);
  await refundOrder({
    user: admin.user,
    orderId: order.id,
    reason: "Guest cancelled after payment",
    method: "cash",
  });

  const after = await InventoryItem.findByPk(item.id);
  expect(Number(after.quantityOnHand)).toBe(Number(before.quantityOnHand) + 6);

  const restoreRows = await StockMovement.findAll({
    where: { type: "restore", referenceType: "pos_order_refund", referenceId: order.id },
  });
  expect(restoreRows).toHaveLength(1);
  expect(Number(restoreRows[0].quantityDelta)).toBe(6);

  const saleRows = await StockMovement.findAll({
    where: { type: "sale", referenceType: "pos_order", referenceId: order.id },
  });
  expect(saleRows).toHaveLength(1);

  await expect(
    refundOrder({
      user: admin.user,
      orderId: order.id,
      reason: "Refund twice",
      method: "cash",
    })
  ).rejects.toMatchObject({ code: "ORDER_NOT_PAID" });
});

test("a payment that would go below zero is rejected and nothing is committed", async () => {
  const shortItem = trackItem(
    await createItem({
      input: {
        name: `P5 Short ${suffix}`,
        sku: `P5-SHORT-${suffix}`,
        unit: "pc",
        quantityOnHand: 1,
        reorderThreshold: 0,
      },
      user: admin.user,
    })
  );
  const shortMenu = trackMenu(
    await makeMenuItem({ price: 300, name: `P5 Short Item ${suffix}` })
  );
  await saveRecipe({
    menuItemId: shortMenu.id,
    lines: [{ inventoryItemId: shortItem.id, quantity: 2 }],
    user: admin.user,
  });

  const shortOrder = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: shortMenu.id, quantity: 1 }],
    orderType: "takeaway",
  });

  await expect(
    recordPayment({
      user: cashier.user,
      orderId: shortOrder.id,
      method: "cash",
      amount: Number(shortOrder.total),
    })
  ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK", status: 409 });

  const stored = await PosOrder.findByPk(shortOrder.id);
  expect(stored.status).toBe("open");
  expect(stored.stockDeductedAt).toBeNull();
  expect(await Payment.count({ where: { orderId: shortOrder.id } })).toBe(0);
  expect(
    Number((await InventoryItem.findByPk(shortItem.id)).quantityOnHand)
  ).toBe(1);
});

test("a menu item without a recipe is flagged but still paid", async () => {
  const plainMenu = trackMenu(
    await makeMenuItem({ price: 200, name: `P5 No Recipe ${suffix}` })
  );
  const plainOrder = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: plainMenu.id, quantity: 1 }],
    orderType: "takeaway",
  });
  const paid = await recordPayment({
    user: cashier.user,
    orderId: plainOrder.id,
    method: "cash",
    amount: Number(plainOrder.total),
  });
  expect(paid.order.status).toBe("paid");

  const stored = await PosOrder.findByPk(plainOrder.id);
  expect(stored.stockFlag).toBe("missing_recipe");
  expect(stored.stockDeductedAt).toBeTruthy();
  expect(
    await StockMovement.count({
      where: { type: "sale", referenceType: "pos_order", referenceId: plainOrder.id },
    })
  ).toBe(0);
});

test("saving a recipe records who entered it and asks for verification", async () => {
  await saveRecipe({
    menuItemId: menuItem.id,
    lines: [{ inventoryItemId: item.id, quantity: 3 }],
    user: admin.user,
  });

  const lines = await Recipe.findAll({ where: { menuItemId: menuItem.id } });
  expect(lines).toHaveLength(1);
  const [line] = lines;
  expect(Number(line.quantity)).toBe(3);
  expect(line.verifiedBy).toBe(admin.user.name);
  expect(line.approvedBy).toBe(admin.user.name);
  expect(line.verificationStatus).toBe("NEEDS_VERIFICATION");
  expect(line.sourceClassification).toBe("NEEDS_VERIFICATION");
  expect(line.dateRecorded).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(line.sourceDocumentRef).toContain(admin.user.email);
});

test("inventory summary reports low stock and missing recipes from live rows", async () => {
  const summary = await inventorySummary();
  expect(summary.totalItems).toBeGreaterThanOrEqual(2);
  expect(summary.missingRecipes).toBeGreaterThanOrEqual(1);
  expect(summary.stockValue).toBeGreaterThan(0);
});

test("inventory staff can open every inventory page, other roles cannot", async () => {
  const agent = request.agent(app);
  expect((await login(agent, inventoryUser.email, "Test#12345")).status).toBe(302);

  for (const path of [
    "/inventory",
    "/inventory/movements",
    "/inventory/recipes",
    "/inventory/suppliers",
    "/inventory/categories",
    "/inventory/items/new",
    `/inventory/items/${item.id}`,
    `/inventory/items/${item.id}/edit`,
    "/reports",
    "/reports/export.csv?type=inventory",
  ]) {
    const response = await agent.get(path);
    expect({ path, status: response.status }).toEqual({ path, status: 200 });
  }

  const cashierAgent = request.agent(app);
  await login(cashierAgent, cashier.email, "Test#12345");
  expect((await cashierAgent.get("/inventory")).status).toBe(403);
});

test("stock-in over HTTP writes a movement and a negative issue is rejected", async () => {
  const agent = request.agent(app);
  await login(agent, inventoryUser.email, "Test#12345");
  const { token } = await csrfFrom(agent, `/inventory/items/${item.id}`);
  const before = Number((await InventoryItem.findByPk(item.id)).quantityOnHand);

  const receive = await agent
    .post(`/inventory/items/${item.id}/stock`)
    .type("form")
    .send({ _csrf: token, type: "receive", quantity: "5", reason: "HTTP delivery" });
  expect(receive.status).toBe(302);

  const after = Number((await InventoryItem.findByPk(item.id)).quantityOnHand);
  expect(after).toBe(before + 5);

  const rejected = await agent
    .post(`/inventory/items/${item.id}/stock`)
    .type("form")
    .send({ _csrf: token, type: "issue", quantity: "99999", reason: "Too much" });
  expect(rejected.status).toBe(302);
  expect(Number((await InventoryItem.findByPk(item.id)).quantityOnHand)).toBe(after);
});

test("an inactive employee loses access to operational modules immediately", async () => {
  const employee = await Employee.create({
    employeeNo: `P5-OFF-${suffix}`,
    firstName: "Inactive",
    lastName: "Staff",
    status: "inactive",
  });
  const user = await createTestUser({
    email: uniqueEmail("p5.inactive"),
    roleSlug: "inventory_staff",
  });
  await user.update({ employeeId: employee.id });
  employeeIds.push(employee.id);
  userIds.push(user.id);

  const agent = request.agent(app);
  expect((await login(agent, user.email, "Test#12345")).status).toBe(302);
  const response = await agent.get("/inventory");
  expect(response.status).toBe(403);
  expect(response.text).toContain("employee record is not active");
});
