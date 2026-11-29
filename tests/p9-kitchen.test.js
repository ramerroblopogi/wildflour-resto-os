import { Op } from "sequelize";
import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import {
  sequelize,
  AuditLog,
  PosOrder,
  PosOrderItem,
  PosShift,
  StockMovement,
  User,
} from "../models/index.js";
import { csrfFrom, login, createTestUser, uniqueEmail } from "./helpers.js";
import { makeMenuItem, makePosUser, openShiftFor, cleanupPosFixtures } from "./p4-helpers.js";
import { createOrder } from "../services/posService.js";
import {
  cancelOrder,
  listKitchenOrders,
  markItemReady,
  statusesForOrders,
  transitionOrder,
} from "../services/kitchenService.js";

const employeeIds = [];
const userIds = [];
const menuItemIds = [];
const orderIds = [];
let posUser;
let adminUser;

async function makeOrder(items) {
  const order = await createOrder({
    user: posUser.user,
    items,
    orderType: "dine_in",
  });
  orderIds.push(order.id);
  return order;
}

beforeAll(async () => {
  const agent = request.agent(app);
  await login(agent, config.admin.email, config.admin.password);
  adminUser = await User.findOne({ where: { email: config.admin.email } });

  // Any shift left open by another suite belongs to a terminal this test does
  // not own; closing it keeps the POS operator check deterministic.
  await PosShift.update(
    { status: "closed", closedAt: new Date() },
    { where: { status: "open" } }
  );

  posUser = await makePosUser({ label: "kitchen" });
  employeeIds.push(posUser.employee.id);
  userIds.push(posUser.user.id);
  await openShiftFor(posUser.user, 0);
});

afterAll(async () => {
  if (orderIds.length) {
    await AuditLog.destroy({
      where: { entityType: "pos_order", entityId: { [Op.in]: orderIds } },
    });
    await PosOrder.destroy({ where: { id: { [Op.in]: orderIds } } });
  }
  await cleanupPosFixtures({ employeeIds, userIds, menuItemIds });
  await sequelize.close();
});

test("a confirmed POS order appears in the kitchen and follows the status chain", async () => {
  const menuItem = await makeMenuItem({ price: 250 });
  menuItemIds.push(menuItem.id);
  const order = await makeOrder([{ menuItemId: menuItem.id, quantity: 2 }]);

  expect(order.kitchenStatus).toBe("pending");
  // MySQL does not return untouched columns on INSERT, so read the row back.
  const fresh = await PosOrder.findByPk(order.id);
  expect(fresh.stockDeductedAt).toBeNull();

  const queue = await listKitchenOrders({ scope: "active" });
  expect(queue.rows.some((row) => row.id === order.id)).toBe(true);
  expect(queue.rows[0].elapsedMinutes).toBeGreaterThanOrEqual(0);

  const accepted = await transitionOrder({
    orderId: order.id,
    action: "accept",
    actorId: posUser.user.id,
  });
  expect(accepted.kitchenStatus).toBe("accepted");
  expect(accepted.kitchenAcceptedAt).not.toBeNull();

  const preparing = await transitionOrder({
    orderId: order.id,
    action: "start",
    actorId: posUser.user.id,
  });
  expect(preparing.kitchenStatus).toBe("preparing");

  const ready = await transitionOrder({
    orderId: order.id,
    action: "ready",
    actorId: posUser.user.id,
  });
  expect(ready.kitchenStatus).toBe("ready");

  const items = await PosOrderItem.findAll({ where: { orderId: order.id } });
  expect(items.every((item) => item.kitchenStatus === "ready")).toBe(true);

  const completed = await transitionOrder({
    orderId: order.id,
    action: "complete",
    actorId: posUser.user.id,
  });
  expect(completed.kitchenStatus).toBe("completed");
  expect(completed.kitchenCompletedAt).not.toBeNull();

  await expect(
    transitionOrder({ orderId: order.id, action: "accept", actorId: posUser.user.id })
  ).rejects.toMatchObject({ status: 409, code: "KITCHEN_BAD_TRANSITION" });

  const history = await listKitchenOrders({ scope: "history" });
  expect(history.rows.some((row) => row.id === order.id)).toBe(true);
});

test("item-level readiness closes the ticket when the last line is ready", async () => {
  const first = await makeMenuItem({ price: 90 });
  const second = await makeMenuItem({ price: 95 });
  menuItemIds.push(first.id, second.id);

  const order = await makeOrder([
    { menuItemId: first.id, quantity: 1 },
    { menuItemId: second.id, quantity: 1 },
  ]);
  await transitionOrder({ orderId: order.id, action: "accept" });
  const items = await PosOrderItem.findAll({ where: { orderId: order.id }, order: [["id", "ASC"]] });

  const partial = await markItemReady({
    orderId: order.id,
    itemId: items[0].id,
    actorId: adminUser.id,
  });
  expect(partial.orderReady).toBe(false);

  const full = await markItemReady({
    orderId: order.id,
    itemId: items[1].id,
    actorId: adminUser.id,
  });
  expect(full.orderReady).toBe(true);

  const stored = await PosOrder.findByPk(order.id);
  expect(stored.kitchenStatus).toBe("ready");

  await expect(
    markItemReady({ orderId: order.id, itemId: items[0].id, actorId: adminUser.id })
  ).rejects.toMatchObject({ status: 409, code: "KITCHEN_ITEM_DONE" });
});

test("cancelling a ticket requires a reason and writes an audit row", async () => {
  const menuItem = await makeMenuItem({ price: 300 });
  menuItemIds.push(menuItem.id);
  const order = await makeOrder([{ menuItemId: menuItem.id, quantity: 1 }]);

  await expect(
    cancelOrder({ orderId: order.id, actorId: adminUser.id, reason: "no" })
  ).rejects.toMatchObject({ status: 422, code: "KITCHEN_REASON_REQUIRED" });

  const cancelled = await cancelOrder({
    orderId: order.id,
    actorId: adminUser.id,
    reason: "Guest left before the food was started",
  });
  expect(cancelled.kitchenStatus).toBe("cancelled");
  expect(cancelled.kitchenCancelReason).toContain("Guest left");

  const audit = await AuditLog.findOne({
    where: { action: "kitchen.cancel", entityId: order.id },
    order: [["id", "DESC"]],
  });
  expect(audit).not.toBeNull();
  expect(audit.metadata.reason).toContain("Guest left");
});

test("kitchen transitions never deduct inventory twice", async () => {
  const menuItem = await makeMenuItem({ price: 400 });
  menuItemIds.push(menuItem.id);
  const order = await makeOrder([{ menuItemId: menuItem.id, quantity: 3 }]);
  const before = await StockMovement.count();

  await transitionOrder({ orderId: order.id, action: "accept" });
  await transitionOrder({ orderId: order.id, action: "start" });
  await transitionOrder({ orderId: order.id, action: "ready" });
  await transitionOrder({ orderId: order.id, action: "complete" });

  const after = await StockMovement.count();
  const stored = await PosOrder.findByPk(order.id);
  expect(after).toBe(before);
  expect(stored.stockDeductedAt).toBeNull();
});

test("POS reads the kitchen state through the polling endpoint and the order page", async () => {
  const menuItem = await makeMenuItem({ price: 150 });
  menuItemIds.push(menuItem.id);
  const order = await makeOrder([{ menuItemId: menuItem.id, quantity: 1 }]);
  await transitionOrder({ orderId: order.id, action: "accept" });

  const payload = await statusesForOrders([order.id]);
  expect(payload).toHaveLength(1);
  expect(payload[0].kitchenStatus).toBe("accepted");

  const cashier = request.agent(app);
  await login(cashier, posUser.email, "Test#12345");
  const api = await cashier.get(`/kitchen/api/statuses?ids=${order.id}`);
  expect(api.status).toBe(200);
  expect(api.body.orders[0].kitchenStatus).toBe("accepted");

  const page = await cashier.get(`/pos/orders/${order.id}`);
  expect(page.status).toBe(200);
  expect(page.text).toContain("Kitchen status");
  expect(page.text).toContain("Accepted");
});

test("Kitchen Staff can work tickets but cannot reach HR, payroll or the POS", async () => {
  const email = uniqueEmail("p9.kitchen.role");
  const kitchenUser = await createTestUser({
    email,
    roleSlug: "kitchen_staff",
    name: "P9 Kitchen Staff",
  });
  userIds.push(kitchenUser.id);
  const agent = request.agent(app);
  await login(agent, email, "Test#12345");

  expect((await agent.get("/kitchen")).status).toBe(200);
  expect((await agent.get("/hr/employees")).status).toBe(403);
  expect((await agent.get("/hr/payroll")).status).toBe(403);
  expect((await agent.get("/pos")).status).toBe(403);

  const menuItem = await makeMenuItem({ price: 120 });
  menuItemIds.push(menuItem.id);
  const order = await makeOrder([{ menuItemId: menuItem.id, quantity: 1 }]);

  const { token } = await csrfFrom(agent, "/kitchen");
  const accepted = await agent
    .post(`/kitchen/orders/${order.id}/accept`)
    .type("form")
    .send({ _csrf: token });
  expect(accepted.status).toBe(302);

  const stored = await PosOrder.findByPk(order.id);
  expect(stored.kitchenStatus).toBe("accepted");

  const cashier = request.agent(app);
  await login(cashier, posUser.email, "Test#12345");
  const { token: cashierToken } = await csrfFrom(cashier, "/hr/leave/new");
  const refused = await cashier
    .post(`/kitchen/orders/${order.id}/start`)
    .type("form")
    .send({ _csrf: cashierToken });
  expect(refused.status).toBe(403);
});

test("the kitchen board renders sorted and filtered", async () => {
  const agent = request.agent(app);
  await login(agent, config.admin.email, config.admin.password);

  const page = await agent.get("/kitchen?sort=orderNo&dir=asc");
  expect(page.status).toBe(200);
  expect(page.text).toContain("Kitchen display");
  expect(page.text).toContain('aria-sort="ascending"');

  const filtered = await agent.get("/kitchen?status=pending&q=XYZ-NO-MATCH");
  expect(filtered.status).toBe(200);
  expect(filtered.text).toContain("No ticket in the kitchen");

  const injection = await agent.get("/kitchen?sort=1;DROP%20TABLE%20pos_orders");
  expect(injection.status).toBe(200);
});
