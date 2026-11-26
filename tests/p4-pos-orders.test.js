import request from "supertest";
import app from "../index.js";
import {
  sequelize,
  PosOrder,
  PosOrderItem,
  Payment,
  PosReceipt,
  PosRefund,
  MenuItem,
  Reservation,
} from "../models/index.js";
import {
  createOrder,
  recordPayment,
  applyDiscount,
  decideDiscount,
  voidOrder,
  refundOrder,
  getOrderDetail,
  openShift,
} from "../services/posService.js";
import { issueReceipt } from "../services/receiptService.js";
import { computeTotals, toCents, fromCents } from "../services/pricingService.js";
import { login, csrfFrom } from "./helpers.js";
import {
  makePosUser,
  makePlainUser,
  makeMenuItem,
  cleanupPosFixtures,
} from "./p4-helpers.js";

const employeeIds = [];
const userIds = [];
const orderIds = [];
const menuItemIds = [];

let cashier;
let manager;
let menuItem;
let paidOrder;
let paidReceipt;
let agent;

function trackOrder(order) {
  orderIds.push(order.id);
  return order;
}

beforeAll(async () => {
  cashier = await makePosUser({ roleSlug: "cashier", label: "orders" });
  manager = await makePlainUser({ roleSlug: "administrator" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id, manager.user.id);
  await openShift({ user: cashier.user, openingFloat: 1000 });
  menuItem = await makeMenuItem({ price: 1120 });
  menuItemIds.push(menuItem.id);

  agent = request.agent(app);
  const signIn = await login(agent, cashier.email, "Test#12345");
  expect(signIn.status).toBe(302);
});

afterAll(async () => {
  await cleanupPosFixtures({ employeeIds, userIds, menuItemIds });
  await sequelize.close();
});

test("an order stores the server-computed VAT-inclusive totals and a daily number", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 2 }],
      orderType: "dine_in",
      guestLabel: "P4 test guest",
    })
  );

  expect(order.orderNo).toMatch(/^WF-\d{8}-\d{4}$/);
  expect(order.status).toBe("open");
  expect(Number(order.subtotal)).toBe(Number(menuItem.price) * 2);
  expect(Number(order.total)).toBe(Number(order.subtotal));
  expect(Number(order.taxAmount)).toBeGreaterThan(0);
  expect(Number(order.discountAmount)).toBe(0);
  expect(order.activeReservationKey).toBeNull();

  const items = await PosOrderItem.findAll({ where: { orderId: order.id } });
  expect(items).toHaveLength(1);
  expect(items[0].itemName).toBe(menuItem.name);
  expect(Number(items[0].lineTotal)).toBe(Number(menuItem.price) * 2);
});

test("an empty cart and an unavailable item are refused", async () => {
  await expect(
    createOrder({ user: cashier.user, items: [] })
  ).rejects.toMatchObject({ code: "EMPTY_CART" });

  await menuItem.update({ isAvailable: false });
  try {
    await expect(
      createOrder({ user: cashier.user, items: [{ menuItemId: menuItem.id, quantity: 1 }] })
    ).rejects.toMatchObject({ code: "MENU_ITEM_UNAVAILABLE", status: 409 });
  } finally {
    await menuItem.update({ isAvailable: true });
  }
});

test("a cash payment marks the order paid, issues a receipt and returns change", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "takeaway",
    })
  );
  const total = Number(order.total);

  const result = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: total,
    tendered: total + 125.5,
  });

  expect(result.duplicate).toBe(false);
  expect(result.changeDue).toBe(125.5);
  expect(result.order.status).toBe("paid");
  expect(result.receipt).toBeTruthy();
  expect(result.receipt.receiptNo).toMatch(/^RCPT-\d{8}-\d{4}$/);
  expect(Number(result.receipt.total)).toBe(total);

  const reloaded = await PosOrder.findByPk(order.id);
  expect(reloaded.status).toBe("paid");
  expect(reloaded.completedAt).toBeTruthy();

  paidOrder = await getOrderDetail(order.id);
  paidReceipt = await PosReceipt.findOne({ where: { orderId: order.id } });

  await expect(
    recordPayment({ user: cashier.user, orderId: order.id, method: "cash", amount: 1 })
  ).rejects.toMatchObject({ code: "ORDER_NOT_OPEN", status: 409 });
});

test("split payments are accepted and the order is only paid once fully settled", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 3 }],
    })
  );
  const totalCents = toCents(order.total);
  const firstCents = Math.floor(totalCents / 2);

  const first = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: fromCents(firstCents),
    tendered: fromCents(firstCents),
  });
  expect(first.order.status).toBe("open");
  expect(first.receipt).toBeNull();
  expect(first.remaining).toBe(fromCents(totalCents - firstCents));

  const second = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "gcash",
    amount: first.remaining,
    referenceNo: "GCASH-TEST-7788",
  });
  expect(second.order.status).toBe("paid");
  expect(second.receipt).toBeTruthy();

  const payments = await Payment.findAll({ where: { orderId: order.id } });
  expect(payments).toHaveLength(2);
  expect(payments.map((payment) => payment.method).sort()).toEqual(["cash", "gcash"]);
});

test("an overpayment is rejected and a non-cash payment needs a reference", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
    })
  );
  const total = Number(order.total);

  await expect(
    recordPayment({ user: cashier.user, orderId: order.id, method: "cash", amount: total + 1 })
  ).rejects.toMatchObject({ code: "PAYMENT_EXCEEDS_BALANCE", status: 409 });

  await expect(
    recordPayment({ user: cashier.user, orderId: order.id, method: "gcash", amount: total })
  ).rejects.toMatchObject({ code: "REFERENCE_REQUIRED" });

  const payments = await Payment.findAll({ where: { orderId: order.id } });
  expect(payments).toHaveLength(0);
});

test("a repeated request key records exactly one payment", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
    })
  );
  const payload = {
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: 1,
    requestKey: `p4-key-${Date.now()}`,
  };

  const first = await recordPayment(payload);
  const second = await recordPayment(payload);

  expect(first.duplicate).toBe(false);
  expect(second.duplicate).toBe(true);
  expect(second.payment.id).toBe(first.payment.id);
  const payments = await Payment.findAll({ where: { orderId: order.id } });
  expect(payments).toHaveLength(1);
});

test("a Senior discount is blocked until a manager approves it, then recalculates legally", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
    })
  );

  const requested = await applyDiscount({
    user: cashier.user,
    orderId: order.id,
    discountType: "senior",
    reference: "SC-2026-000123",
    holderName: "Juan Dela Cruz",
  });

  const expected = computeTotals({
    lines: [{ unitPrice: menuItem.price, quantity: 1, isTaxable: menuItem.isTaxable }],
    discountType: "senior",
    discountRate: 20,
    taxRate: 12,
  });

  expect(requested.order.discountStatus).toBe("pending");
  expect(Number(requested.order.discountAmount)).toBe(expected.discountAmount);
  expect(Number(requested.order.taxAmount)).toBe(0);
  expect(Number(requested.order.total)).toBe(expected.total);

  await expect(
    recordPayment({ user: cashier.user, orderId: order.id, method: "cash", amount: expected.total })
  ).rejects.toMatchObject({ code: "DISCOUNT_PENDING_APPROVAL", status: 409 });

  const approved = await decideDiscount({
    user: manager.user,
    orderId: order.id,
    decision: "approve",
  });
  expect(approved.discountStatus).toBe("approved");
  expect(approved.discountApprovedBy).toBe(manager.user.id);
  expect(approved.discountApprovedAt).toBeTruthy();

  const paid = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(approved.total),
    tendered: Number(approved.total),
  });
  expect(paid.order.status).toBe("paid");
  expect(paid.receipt.discountType).toBe("senior");
  expect(paid.receipt.discountReference).toBe("SC-2026-000123");
  expect(Number(paid.receipt.taxAmount)).toBe(0);
});

test("a discount request without an ID reference or holder name is refused", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
    })
  );

  await expect(
    applyDiscount({
      user: cashier.user,
      orderId: order.id,
      discountType: "pwd",
      reference: "",
      holderName: "Someone",
    })
  ).rejects.toMatchObject({ code: "DISCOUNT_REFERENCE_REQUIRED" });

  await expect(
    applyDiscount({
      user: cashier.user,
      orderId: order.id,
      discountType: "pwd",
      reference: "PWD-1234",
      holderName: "",
    })
  ).rejects.toMatchObject({ code: "DISCOUNT_HOLDER_REQUIRED" });
});

test("an open order can be voided with a reason, and a paid order cannot", async () => {
  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
    })
  );

  await expect(
    voidOrder({ user: manager.user, orderId: order.id, reason: "no" })
  ).rejects.toMatchObject({ code: "REASON_REQUIRED" });

  const voided = await voidOrder({
    user: manager.user,
    orderId: order.id,
    reason: "Guest cancelled before payment",
  });
  expect(voided.status).toBe("voided");
  expect(voided.voidedBy).toBe(manager.user.id);
  expect(voided.activeReservationKey).toBeNull();

  await expect(
    voidOrder({ user: manager.user, orderId: paidOrder.id, reason: "Wrong order entirely" })
  ).rejects.toMatchObject({ code: "ORDER_ALREADY_PAID", status: 409 });
});

test("a paid order refund keeps the receipt immutable and marks payments refunded", async () => {
  const beforeLines = JSON.parse(JSON.stringify(paidReceipt.lines));

  const result = await refundOrder({
    user: manager.user,
    orderId: paidOrder.id,
    reason: "Guest reported a billing error",
    method: "cash",
  });

  expect(result.refund.refundNo).toMatch(/^RFND-\d{8}-\d{4}$/);
  expect(result.refund.status).toBe("processed");
  expect(result.refund.approvedBy).toBe(manager.user.id);
  expect(Number(result.amount)).toBe(Number(paidOrder.total));

  const order = await PosOrder.findByPk(paidOrder.id);
  expect(order.status).toBe("refunded");
  expect(order.activeReservationKey).toBeNull();

  const payments = await Payment.findAll({ where: { orderId: paidOrder.id } });
  expect(payments.every((payment) => payment.status === "refunded")).toBe(true);

  const receipt = await PosReceipt.findOne({ where: { orderId: paidOrder.id } });
  expect(receipt).toBeTruthy();
  expect(receipt.receiptNo).toBe(paidReceipt.receiptNo);
  expect(receipt.lines).toEqual(beforeLines);

  await expect(
    refundOrder({ user: manager.user, orderId: paidOrder.id, reason: "Refund it again" })
  ).rejects.toMatchObject({ code: "ORDER_NOT_PAID" });

  const refunds = await PosRefund.findAll({ where: { orderId: paidOrder.id } });
  expect(refunds).toHaveLength(1);
});

test("issuing a receipt twice returns the original snapshot", async () => {
  const loaded = await getOrderDetail(paidOrder.id);
  const again = await sequelize.transaction((transaction) =>
    issueReceipt({ order: loaded, user: cashier.user, transaction })
  );

  expect(again.id).toBe(paidReceipt.id);
  expect(again.receiptNo).toBe(paidReceipt.receiptNo);
  expect(await PosReceipt.count({ where: { orderId: paidOrder.id } })).toBe(1);
});

test("a seated reservation creates one active order; voiding frees it without touching P2", async () => {
  const reservation = await Reservation.create({
    code: `P4-T-${Date.now()}`,
    guestName: "Reservation Guest",
    partySize: 2,
    reservationDate: "2027-08-20",
    reservationTime: "19:00",
    durationMinutes: 90,
    status: "seated",
    source: "staff",
  });

  const order = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      reservationId: reservation.id,
    })
  );
  expect(order.reservationId).toBe(reservation.id);
  expect(order.activeReservationKey).toBe(reservation.id);
  expect(order.guestLabel).toBe("Reservation Guest");

  await expect(
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      reservationId: reservation.id,
    })
  ).rejects.toMatchObject({ code: "RESERVATION_ALREADY_ORDERED", status: 409 });

  await voidOrder({
    user: manager.user,
    orderId: order.id,
    reason: "Reservation order replaced",
  });

  const replacement = trackOrder(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 2 }],
      reservationId: reservation.id,
    })
  );
  expect(replacement.id).not.toBe(order.id);

  const stored = await Reservation.findByPk(reservation.id);
  expect(stored.status).toBe("seated");
  expect(stored.guestName).toBe("Reservation Guest");

  await reservation.destroy();
});

test("a non-seated reservation cannot be turned into an order", async () => {
  const reservation = await Reservation.create({
    code: `P4-C-${Date.now()}`,
    guestName: "Confirmed Guest",
    partySize: 2,
    reservationDate: "2027-08-21",
    reservationTime: "18:00",
    durationMinutes: 90,
    status: "confirmed",
    source: "staff",
  });

  await expect(
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      reservationId: reservation.id,
    })
  ).rejects.toMatchObject({ code: "RESERVATION_NOT_SEATED", status: 409 });

  await reservation.destroy();
});

test("order history, detail and receipt pages render for an authorised cashier", async () => {
  const history = await agent.get(`/pos/orders?q=${encodeURIComponent(paidOrder.orderNo)}`);
  expect(history.status).toBe(200);
  expect(history.text).toContain(paidOrder.orderNo);

  const detail = await agent.get(`/pos/orders/${paidOrder.id}`);
  expect(detail.status).toBe(200);
  expect(detail.text).toContain(paidOrder.orderNo);
  expect(detail.text).toContain("Refund");

  const receipt = await agent.get(`/pos/orders/${paidOrder.id}/receipt`);
  expect(receipt.status).toBe(200);
  expect(receipt.text).toContain(paidReceipt.receiptNo);
  expect(receipt.text).toContain("Internal sales receipt");

  const dashboard = await agent.get("/pos");
  expect(dashboard.status).toBe(200);
  expect(dashboard.text).toContain("POS dashboard");
});

test("the cart page renders menu items and a CSRF token", async () => {
  const response = await agent.get("/pos/orders/new");
  expect(response.status).toBe(200);
  expect(response.text).toContain(menuItem.name);
  expect(response.text).toContain('name="_csrf"');
  expect(response.text).toContain("pos-cart-form");
});

test("a POST without a CSRF token is refused and creates nothing", async () => {
  const before = await PosOrder.count();
  const response = await agent
    .post("/pos/orders")
    .type("form")
    .send({ items: JSON.stringify([{ menuItemId: menuItem.id, quantity: 1 }]) });
  expect(response.status).toBe(403);
  expect(await PosOrder.count()).toBe(before);
});

test("order creation over HTTP redirects to the new order", async () => {
  const { token } = await csrfFrom(agent, "/pos/orders/new");
  const response = await agent
    .post("/pos/orders")
    .type("form")
    .send({
      _csrf: token,
      order_type: "takeaway",
      items: JSON.stringify([{ menuItemId: menuItem.id, quantity: 1 }]),
      guest_label: "HTTP guest",
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toMatch(/^\/pos\/orders\/\d+$/);

  const created = await PosOrder.findOne({ where: { guestLabel: "HTTP guest" } });
  expect(created).toBeTruthy();
  expect(created.cashierEmployeeId).toBe(cashier.employee.id);
  orderIds.push(created.id);
});
