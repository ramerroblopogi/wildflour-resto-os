import request from "supertest";
import app from "../index.js";
import {
  sequelize,
  AuditLog,
  Payment,
  PosOrder,
  PosReceipt,
  StockMovement,
} from "../models/index.js";
import {
  applyDiscount,
  createOrder,
  decideDiscount,
  getOrderDetail,
  openShift,
  recordPayment,
} from "../services/posService.js";
import { login } from "./helpers.js";
import {
  makePosUser,
  makePlainUser,
  makeMenuItem,
  cleanupPosFixtures,
} from "./p4-helpers.js";

const employeeIds = [];
const userIds = [];
const menuItemIds = [];
const orderIds = [];

let cashier;
let approver;
let cashierAgent;
let hrAgent;

const LONG_NAME =
  "Wildflour Signature Sourdough Club Sandwich with Roasted Heirloom Tomato Confit and Hand-Cut Chips";

function track(order) {
  orderIds.push(order.id);
  return order;
}

async function paidCashOrder({ items, guestLabel = "Receipt test guest" }) {
  const order = track(
    await createOrder({
      user: cashier.user,
      items,
      orderType: "dine_in",
      guestLabel,
    })
  );
  const result = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(order.total),
    tendered: Number(order.total) + 80,
  });
  return { order: result.order, receipt: result.receipt };
}

beforeAll(async () => {
  cashier = await makePosUser({ roleSlug: "cashier", label: "receipt" });
  approver = await makePlainUser({ roleSlug: "administrator" });
  const hr = await makePlainUser({ roleSlug: "hr_staff" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id, approver.user.id, hr.user.id);
  await openShift({ user: cashier.user, openingFloat: 500 });

  cashierAgent = request.agent(app);
  const signedIn = await login(cashierAgent, cashier.email, "Test#12345");
  expect(signedIn.status).toBe(302);

  hrAgent = request.agent(app);
  const hrSignedIn = await login(hrAgent, hr.email, "Test#12345");
  expect(hrSignedIn.status).toBe(302);
});

afterAll(async () => {
  await cleanupPosFixtures({ employeeIds, userIds, menuItemIds });
  await sequelize.close();
});

test("the receipt page prints the immutable snapshot, not recomputed numbers", async () => {
  const coffee = await makeMenuItem({ price: 180 });
  const sandwich = await makeMenuItem({ price: 480, name: LONG_NAME });
  menuItemIds.push(coffee.id, sandwich.id);

  const { order, receipt } = await paidCashOrder({
    items: [
      { menuItemId: coffee.id, quantity: 2, notes: "Oat milk, extra hot" },
      { menuItemId: sandwich.id, quantity: 1 },
    ],
    guestLabel: "Table 7 party",
  });

  const stored = await PosReceipt.findOne({ where: { orderId: order.id } });
  expect(stored.id).toBe(receipt.id);
  expect(stored.lines).toHaveLength(2);

  const response = await cashierAgent.get(`/pos/orders/${order.id}/receipt`);
  expect(response.status).toBe(200);
  const html = response.text;

  expect(html).toContain(stored.receiptNo);
  expect(html).toContain(order.orderNo);
  expect(html).toContain(stored.cashierName);
  expect(html).toContain("Paid in full");
  expect(html).toContain("Table 7 party");
  expect(html).toContain(LONG_NAME);
  expect(html).toContain("Oat milk, extra hot");
  expect(html).toContain(">2<");
  expect(html).toContain("₱180.00");
  expect(html).toContain("₱360.00");
  expect(html).toContain("₱480.00");
  expect(html).toContain(`₱${Number(stored.total).toFixed(2)}`);
  expect(html).toContain(`₱${Number(stored.amountTendered).toFixed(2)}`);
  expect(html).toContain(`₱${Number(stored.changeDue).toFixed(2)}`);
  expect(html).toContain("Cash");
  expect(html).toContain("VAT");
  expect(html).toContain("Internal sales receipt");

  // The rendered figures come from the saved rows, never from the request.
  const fresh = await PosReceipt.findByPk(stored.id);
  expect(Number(fresh.total)).toBe(Number(stored.total));
  expect(fresh.lines).toEqual(stored.lines);
});

test("the paid order page and order history expose a working print entry point", async () => {
  const item = await makeMenuItem({ price: 250 });
  menuItemIds.push(item.id);
  const { order } = await paidCashOrder({ items: [{ menuItemId: item.id, quantity: 1 }] });

  const detail = await cashierAgent.get(`/pos/orders/${order.id}`);
  expect(detail.status).toBe(200);
  expect(detail.text).toContain("Print receipt");
  expect(detail.text).toContain(`/pos/orders/${order.id}/receipt?print=1`);

  const autoPrint = await cashierAgent.get(`/pos/orders/${order.id}/receipt?print=1`);
  expect(autoPrint.status).toBe(200);
  expect(autoPrint.text).toContain('data-auto-print="1"');
  expect(autoPrint.text).toContain("data-print");
  expect(autoPrint.text).toContain('src="/js/pos.js"');

  const history = await cashierAgent.get("/pos/orders");
  expect(history.status).toBe(200);
  expect(history.text).toContain(`/pos/orders/${order.id}/receipt?print=1`);
});

test("printing and reprinting create no payment, no stock movement and no order change", async () => {
  const item = await makeMenuItem({ price: 320 });
  menuItemIds.push(item.id);
  const { order } = await paidCashOrder({ items: [{ menuItemId: item.id, quantity: 1 }] });

  const beforeOrder = await PosOrder.findByPk(order.id);
  const beforeReceipt = await PosReceipt.findOne({ where: { orderId: order.id } });
  const beforePayments = await Payment.count({ where: { orderId: order.id } });
  const beforeMovements = await StockMovement.count();

  const preview = await cashierAgent.get(`/pos/orders/${order.id}/receipt?print=1`);
  expect(preview.status).toBe(200);
  const reprint = await cashierAgent.get(`/pos/orders/${order.id}/receipt?reprint=1`);
  expect(reprint.status).toBe(200);
  expect(reprint.text).toContain("Reprint");

  const afterOrder = await PosOrder.findByPk(order.id);
  const afterReceipt = await PosReceipt.findOne({ where: { orderId: order.id } });

  expect(await Payment.count({ where: { orderId: order.id } })).toBe(beforePayments);
  expect(await StockMovement.count()).toBe(beforeMovements);
  expect(afterOrder.status).toBe(beforeOrder.status);
  expect(Number(afterOrder.total)).toBe(Number(beforeOrder.total));
  expect(afterOrder.stockDeductedAt?.getTime() ?? null).toBe(
    beforeOrder.stockDeductedAt?.getTime() ?? null
  );
  expect(afterReceipt.updated_at.getTime()).toBe(beforeReceipt.updated_at.getTime());
  expect(afterReceipt.lines).toEqual(beforeReceipt.lines);
  expect(Number(afterReceipt.total)).toBe(Number(beforeReceipt.total));

  const audits = await AuditLog.findAll({
    where: { entityType: "pos_receipt", entityId: beforeReceipt.id },
  });
  const actions = audits.map((row) => row.action);
  expect(actions).toContain("pos.receipt_reprinted");
  expect(actions).toContain("pos.receipt_viewed");
});

test("senior citizen discount details are printed from the approved order", async () => {
  const item = await makeMenuItem({ price: 1000, taxable: false });
  menuItemIds.push(item.id);
  const order = track(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: item.id, quantity: 1 }],
      orderType: "dine_in",
    })
  );

  await applyDiscount({
    user: cashier.user,
    orderId: order.id,
    discountType: "senior",
    reference: "SC-4429-118",
    holderName: "Maria Santos",
  });
  const approved = await decideDiscount({
    user: approver.user,
    orderId: order.id,
    decision: "approve",
  });
  expect(approved.discountStatus).toBe("approved");

  const updated = await getOrderDetail(order.id);
  await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(updated.total),
    tendered: 1000,
  });

  const response = await cashierAgent.get(`/pos/orders/${order.id}/receipt`);
  expect(response.status).toBe(200);
  const stored = await PosReceipt.findOne({ where: { orderId: order.id } });
  expect(Number(stored.discountAmount)).toBeGreaterThan(0);
  expect(response.text).toContain("Senior discount");
  expect(response.text).toContain("SC-4429-118");
  expect(response.text).toContain(`₱${Number(stored.discountAmount).toFixed(2)}`);
  expect(response.text).toContain(`₱${Number(stored.total).toFixed(2)}`);
});

test("58 mm and 80 mm thermal layouts are selectable and styled for print", async () => {
  const item = await makeMenuItem({ price: 99 });
  menuItemIds.push(item.id);
  const { order } = await paidCashOrder({ items: [{ menuItemId: item.id, quantity: 1 }] });

  const base = `/pos/orders/${order.id}/receipt`;
  const narrow = await cashierAgent.get(`${base}?paper=58`);
  expect(narrow.status).toBe(200);
  expect(narrow.text).toContain("wf-paper-58");
  expect(narrow.text).toContain("@page { size: 58mm 297mm; margin: 2mm; }");
  expect(narrow.text).toContain("?paper=80");

  const medium = await cashierAgent.get(`${base}?paper=80`);
  expect(medium.text).toContain("wf-paper-80");
  expect(medium.text).toContain("@page { size: 80mm 297mm; margin: 3mm; }");

  const fallback = await cashierAgent.get(`${base}?paper=999`);
  expect(fallback.text).toContain("wf-paper-a4");
  expect(fallback.text).not.toContain("size: 58mm");

  const css = await cashierAgent.get("/css/wildflour.css");
  expect(css.status).toBe(200);
  expect(css.text).toContain("@media print");
  expect(css.text).toContain("break-inside: avoid");
  expect(css.text).toContain(".wf-paper-58 .wf-receipt");
  expect(css.text).toContain("width: min(58mm, 100%)");
  expect(css.text).toContain("width: min(80mm, 100%)");
});

test("printing a receipt never leaks the dashboard chrome", async () => {
  const item = await makeMenuItem({ price: 150 });
  menuItemIds.push(item.id);
  const { order } = await paidCashOrder({ items: [{ menuItemId: item.id, quantity: 1 }] });

  const response = await cashierAgent.get(`/pos/orders/${order.id}/receipt?print=1`);
  expect(response.status).toBe(200);
  expect(response.text).not.toContain("wf-sidebar");
  expect(response.text).not.toContain("wf-topbar");
  expect(response.text).not.toContain("Order history");
});

test("receipt access is authorized and invalid or unpaid orders fail cleanly", async () => {
  const item = await makeMenuItem({ price: 210 });
  menuItemIds.push(item.id);
  const { order } = await paidCashOrder({ items: [{ menuItemId: item.id, quantity: 1 }] });

  expect((await hrAgent.get(`/pos/orders/${order.id}/receipt`)).status).toBe(403);

  const missing = await cashierAgent.get("/pos/orders/99999999/receipt");
  expect(missing.status).toBe(302);
  expect(missing.headers.location).toBe("/pos/orders");

  const garbage = await cashierAgent.get("/pos/orders/not-a-number/receipt");
  expect(garbage.status).toBe(302);
  expect(garbage.headers.location).toBe("/pos/orders");

  const open = track(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: item.id, quantity: 1 }],
      orderType: "takeaway",
    })
  );
  expect(await PosReceipt.findOne({ where: { orderId: open.id } })).toBeNull();
  const unpaid = await cashierAgent.get(`/pos/orders/${open.id}/receipt`);
  expect(unpaid.status).toBe(302);
  expect(unpaid.headers.location).toBe(`/pos/orders/${open.id}`);
});
