import request from "supertest";
import app from "../index.js";
import { sequelize, PosOrder } from "../models/index.js";
import { createTestUser, login, csrfFrom, uniqueEmail } from "./helpers.js";
import {
  makePosUser,
  makePlainUser,
  makeMenuItem,
  openShiftFor,
  cleanupPosFixtures,
} from "./p4-helpers.js";
import { createOrder, applyDiscount } from "../services/posService.js";

const ROLE_SLUGS = [
  "administrator",
  "host",
  "cashier",
  "inventory_staff",
  "hr_staff",
];

const agents = {};
const plain = {};
const userIds = [];
const employeeIds = [];
const menuItemIds = [];

let cashier;
let manager;
let order;
let menuItem;

beforeAll(async () => {
  for (const slug of ROLE_SLUGS) {
    const email = uniqueEmail(`p4.rbac.${slug}`);
    const user = await createTestUser({ email, roleSlug: slug, name: `P4 ${slug}` });
    plain[slug] = user;
    userIds.push(user.id);
    const agent = request.agent(app);
    const signIn = await login(agent, email, "Test#12345");
    expect(signIn.status).toBe(302);
    agents[slug] = agent;
  }

  cashier = await makePosUser({ roleSlug: "cashier", label: "rbac" });
  manager = await makePlainUser({ roleSlug: "administrator" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id, manager.user.id);

  await openShiftFor(cashier.user, 0);
  menuItem = await makeMenuItem({ price: 1120 });
  menuItemIds.push(menuItem.id);
  order = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: menuItem.id, quantity: 1 }],
  });
  await applyDiscount({
    user: cashier.user,
    orderId: order.id,
    discountType: "senior",
    reference: "SC-RBAC-0001",
    holderName: "RBAC Guest",
  });
});

afterAll(async () => {
  await cleanupPosFixtures({ employeeIds, userIds, menuItemIds });
  await sequelize.close();
});

test("every role's POS landing access matches the existing permission matrix", async () => {
  const expected = {
    administrator: 200,
    host: 200,
    cashier: 200,
    inventory_staff: 200,
    hr_staff: 403,
  };

  for (const slug of ROLE_SLUGS) {
    const response = await agents[slug].get("/pos");
    expect({ role: slug, status: response.status }).toEqual({
      role: slug,
      status: expected[slug],
    });
  }
});

test("only roles with pos.create can open the sell screen", async () => {
  const expected = {
    administrator: 200,
    host: 403,
    cashier: 200,
    inventory_staff: 403,
    hr_staff: 403,
  };

  for (const slug of ROLE_SLUGS) {
    const response = await agents[slug].get("/pos/orders/new");
    expect({ role: slug, status: response.status }).toEqual({
      role: slug,
      status: expected[slug],
    });
  }
});

test("order history is read-only for inventory staff and closed to HR staff", async () => {
  expect((await agents.inventory_staff.get("/pos/orders")).status).toBe(200);
  expect((await agents.inventory_staff.get(`/pos/orders/${order.id}`)).status).toBe(200);
  expect((await agents.hr_staff.get("/pos/orders")).status).toBe(403);
});

test("a cashier cannot approve a discount, void an order or refund it", async () => {
  const { token } = await csrfFrom(agents.cashier, `/pos/orders/${order.id}`);

  const approve = await agents.cashier
    .post(`/pos/orders/${order.id}/discount/approve`)
    .type("form")
    .send({ _csrf: token, decision: "approve" });
  expect(approve.status).toBe(403);

  const voidAttempt = await agents.cashier
    .post(`/pos/orders/${order.id}/void`)
    .type("form")
    .send({ _csrf: token, reason: "Cashier should not void" });
  expect(voidAttempt.status).toBe(403);

  const refundAttempt = await agents.cashier
    .post(`/pos/orders/${order.id}/refund`)
    .type("form")
    .send({ _csrf: token, reason: "Cashier should not refund", method: "cash" });
  expect(refundAttempt.status).toBe(403);

  const stored = await PosOrder.findByPk(order.id);
  expect(stored.discountStatus).toBe("pending");
  expect(stored.status).toBe("open");
});

test("an Admin without an employee record can approve but cannot record a sale", async () => {
  const { token } = await csrfFrom(agents.administrator, `/pos/orders/${order.id}`);
  const approve = await agents.administrator
    .post(`/pos/orders/${order.id}/discount/approve`)
    .type("form")
    .send({ _csrf: token, decision: "approve" });
  expect(approve.status).toBe(302);

  const stored = await PosOrder.findByPk(order.id);
  expect(stored.discountStatus).toBe("approved");
  expect(stored.discountApprovedBy).toBe(plain.administrator.id);

  const before = await PosOrder.count();
  const createToken = await csrfFrom(agents.administrator, "/pos/orders/new");
  const create = await agents.administrator
    .post("/pos/orders")
    .type("form")
    .send({
      _csrf: createToken.token,
      order_type: "takeaway",
      items: JSON.stringify([{ menuItemId: menuItem.id, quantity: 1 }]),
    });
  expect(create.status).toBe(302);
  expect(create.headers.location).toBe("/pos/orders/new");
  expect(await PosOrder.count()).toBe(before);

  const page = await agents.administrator.get("/pos/orders/new");
  expect(page.status).toBe(200);
  expect(page.text).toContain("not linked to an employee record");
});

test("inventory staff cannot POST an order even with a valid CSRF token", async () => {
  const { token } = await csrfFrom(agents.inventory_staff, "/pos");
  const before = await PosOrder.count();
  const response = await agents.inventory_staff
    .post("/pos/orders")
    .type("form")
    .send({
      _csrf: token,
      items: JSON.stringify([{ menuItemId: menuItem.id, quantity: 1 }]),
    });
  expect(response.status).toBe(403);
  expect(await PosOrder.count()).toBe(before);
});

test("an anonymous visitor is redirected to sign in", async () => {
  const response = await request(app).get("/pos");
  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/login");
});

test("the POS navigation is visible to permitted roles only", async () => {
  const cashierDashboard = await agents.cashier.get("/dashboard");
  expect(cashierDashboard.status).toBe(200);
  expect(cashierDashboard.text).toContain("Point of sale");
  expect(cashierDashboard.text).toContain("Order history");

  const hrDashboard = await agents.hr_staff.get("/dashboard");
  expect(hrDashboard.status).toBe(200);
  expect(hrDashboard.text).not.toContain("Point of sale");
});

test("the five-role POS matrix keeps approvals with Admin only", async () => {
  const rows = await sequelize.query(
    "SELECT rp.module, r.slug, rp.can_view, rp.can_create, rp.can_update, rp.can_delete " +
      "FROM role_permissions rp JOIN roles r ON r.id = rp.role_id " +
      "WHERE rp.module = 'pos' ORDER BY r.slug",
    { type: "SELECT" }
  );
  expect(rows).toHaveLength(4);
  const byRole = Object.fromEntries(rows.map((row) => [row.slug, row]));

  expect(Number(byRole.administrator.can_delete)).toBe(1);
  expect(Number(byRole.cashier.can_delete)).toBe(0);
  expect(Number(byRole.host.can_update)).toBe(0);
  expect(Number(byRole.host.can_create)).toBe(0);
  expect(Number(byRole.inventory_staff.can_create)).toBe(0);
  expect(byRole.hr_staff).toBeUndefined();
});
