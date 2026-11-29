import request from "supertest";
import app from "../index.js";
import {
  sequelize,
  PosOrder,
  PosOrderItem,
  Reservation,
  ReservationTable,
  RestaurantTable,
} from "../models/index.js";
import { createOrder } from "../services/posService.js";
import { login, csrfFrom } from "./helpers.js";
import {
  makePosUser,
  makeMenuItem,
  openShiftFor,
  cleanupPosFixtures,
} from "./p4-helpers.js";

const suffix = `${Date.now()}`;
const employeeIds = [];
const userIds = [];
const menuItemIds = [];
const tableIds = [];
const reservationIds = [];
const orderIds = [];

let cashier;
let menuItem;
let agent;

beforeAll(async () => {
  cashier = await makePosUser({ roleSlug: "cashier", label: "ordertype" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id);
  await openShiftFor(cashier.user, 0);

  menuItem = await makeMenuItem({
    price: 500,
    name: `P11 Order Type Item ${suffix}`,
  });
  menuItemIds.push(menuItem.id);

  agent = request.agent(app);
  await login(agent, cashier.email, "Test#12345");
});

afterAll(async () => {
  await cleanupPosFixtures({ employeeIds, userIds, menuItemIds });
  if (reservationIds.length) {
    await ReservationTable.destroy({ where: { reservationId: reservationIds } });
    await Reservation.destroy({ where: { id: reservationIds } });
  }
  if (tableIds.length) await RestaurantTable.destroy({ where: { id: tableIds } });
  await sequelize.close();
});

async function seatedReservation(label, { status = "seated" } = {}) {
  const table = await RestaurantTable.create({
    label: `${label}-${suffix}`,
    capacity: 4,
    status: status === "seated" ? "occupied" : "available",
  });
  tableIds.push(table.id);

  const reservation = await Reservation.create({
    code: `${label}-${suffix}`,
    guestName: `Guest ${label}`,
    partySize: 3,
    reservationDate: "2027-10-01",
    reservationTime: "18:30",
    durationMinutes: 90,
    tableId: table.id,
    status,
    source: "staff",
    seatedAt: status === "seated" ? new Date() : null,
  });
  reservationIds.push(reservation.id);
  await ReservationTable.create({ reservationId: reservation.id, tableId: table.id });
  return { table, reservation };
}

/** Removes orders this suite created so counts stay predictable. */
async function track(order) {
  orderIds.push(order.id);
  return order;
}

test("the order form offers walk-in, reserved and takeaway with one mode-driven panel", async () => {
  const { table, reservation } = await seatedReservation("P11-FORM");
  const response = await agent.get("/pos/orders/new");
  expect(response.status).toBe(200);

  /* The reservation option must carry a usable id, or a reserved order can
     never be submitted. */
  expect(response.text).toContain(`value="${reservation.id}"`);
  expect(response.text).toContain(`data-reservation-table="${table.id}"`);
  expect(response.text).toContain(reservation.code);

  expect(response.text).toContain('name="order_type"');
  expect(response.text).toContain('value="walk_in"');
  expect(response.text).toContain('value="reserved"');
  expect(response.text).toContain('value="takeaway"');
  expect(response.text).toContain("data-reservation-panel");
  expect(response.text).toContain("data-table-field");
  expect(response.text).toContain("data-guest-label");

  /* Walk-in is the default, so the reservation fields start out of reach. */
  expect(response.text).toMatch(/value="walk_in" selected/);
  expect(response.text).toMatch(/data-reservation-panel[\s\S]{0,80}hidden/);
});

test("a reserved order over HTTP attaches the seated reservation and its table", async () => {
  const { table, reservation } = await seatedReservation("P11-HTTP-RES");
  const { token } = await csrfFrom(agent, "/pos/orders/new");

  const response = await agent
    .post("/pos/orders")
    .type("form")
    .send({
      _csrf: token,
      order_type: "reserved",
      reservation_id: String(reservation.id),
      items: JSON.stringify([{ menuItemId: menuItem.id, quantity: 1 }]),
    });

  expect(response.status).toBe(302);
  const orderId = Number(response.headers.location.split("/").pop());
  const created = await track(await PosOrder.findByPk(orderId));

  expect(created.reservationId).toBe(reservation.id);
  expect(created.activeReservationKey).toBe(reservation.id);
  expect(created.orderType).toBe("dine_in");
  expect(created.tableId).toBe(table.id);
  expect(created.guestLabel).toBe(reservation.guestName);

  /* Booking a sale must not mutate or cancel the reservation itself. */
  expect((await Reservation.findByPk(reservation.id)).status).toBe("seated");
});

test("a walk-in order ignores a posted reservation id and saves nothing reservation-specific", async () => {
  const { table, reservation } = await seatedReservation("P11-WALKIN");
  const { token } = await csrfFrom(agent, "/pos/orders/new");
  const guestLabel = `Walk-in ${suffix}`;

  const response = await agent
    .post("/pos/orders")
    .type("form")
    .send({
      _csrf: token,
      order_type: "walk_in",
      reservation_id: String(reservation.id),
      table_id: String(table.id),
      guest_label: guestLabel,
      items: JSON.stringify([{ menuItemId: menuItem.id, quantity: 2 }]),
    });

  expect(response.status).toBe(302);
  const created = await track(
    await PosOrder.findOne({ where: { guestLabel } })
  );

  expect(created).toBeTruthy();
  expect(created.reservationId).toBeNull();
  expect(created.activeReservationKey).toBeNull();
  expect(created.orderType).toBe("dine_in");
  expect(created.guestLabel).toBe(guestLabel);

  /* The booking keeps waiting for its own order. */
  const stillSeated = await Reservation.findByPk(reservation.id);
  expect(stillSeated.status).toBe("seated");
  expect(
    await PosOrder.count({ where: { reservationId: reservation.id } })
  ).toBe(0);
});

test("takeaway drops reservation data even when the browser still posts it", async () => {
  const { reservation } = await seatedReservation("P11-TAKEAWAY");

  const order = await track(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "takeaway",
      reservationId: reservation.id,
      tableId: reservation.tableId,
    })
  );

  expect(order.orderType).toBe("takeaway");
  expect(order.reservationId).toBeNull();
  expect(order.activeReservationKey).toBeNull();
  expect((await Reservation.findByPk(reservation.id)).status).toBe("seated");
});

test("a reserved order is refused without a reservation", async () => {
  const before = await PosOrder.count();
  await expect(
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "reserved",
    })
  ).rejects.toMatchObject({ code: "RESERVATION_REQUIRED", status: 422 });
  expect(await PosOrder.count()).toBe(before);
});

test("a reserved order cannot use a booking that is not seated", async () => {
  const { reservation } = await seatedReservation("P11-CONFIRMED", {
    status: "confirmed",
  });

  await expect(
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "reserved",
      reservationId: reservation.id,
    })
  ).rejects.toMatchObject({ code: "RESERVATION_NOT_SEATED", status: 409 });
});

test("a reservation can only be attached to one active order", async () => {
  const { reservation } = await seatedReservation("P11-DUPLICATE");

  await track(
    await createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "reserved",
      reservationId: reservation.id,
    })
  );

  await expect(
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "reserved",
      reservationId: reservation.id,
    })
  ).rejects.toMatchObject({ code: "RESERVATION_ALREADY_ORDERED", status: 409 });
});

test("an unknown order type is rejected", async () => {
  const before = await PosOrder.count();
  await expect(
    createOrder({
      user: cashier.user,
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
      orderType: "delivery",
    })
  ).rejects.toMatchObject({ code: "INVALID_ORDER_TYPE" });
  expect(await PosOrder.count()).toBe(before);
});

test("the same cart keeps its lines, quantities and total across order types", async () => {
  const { reservation } = await seatedReservation("P11-CART");
  const items = [
    { menuItemId: menuItem.id, quantity: 2 },
    { menuItemId: menuItem.id, quantity: 1, notes: "no sauce" },
  ];

  const walkIn = await track(
    await createOrder({ user: cashier.user, items, orderType: "walk_in" })
  );
  const reserved = await track(
    await createOrder({
      user: cashier.user,
      items,
      orderType: "reserved",
      reservationId: reservation.id,
    })
  );

  expect(Number(reserved.total)).toBe(Number(walkIn.total));
  expect(Number(reserved.subtotal)).toBe(Number(walkIn.subtotal));
  expect(Number(reserved.taxAmount)).toBe(Number(walkIn.taxAmount));

  const [walkInLines, reservedLines] = await Promise.all([
    PosOrderItem.findAll({ where: { orderId: walkIn.id } }),
    PosOrderItem.findAll({ where: { orderId: reserved.id } }),
  ]);
  expect(walkInLines.length).toBe(2);
  expect(reservedLines.length).toBe(2);
  expect(
    reservedLines.reduce((sum, line) => sum + Number(line.quantity), 0)
  ).toBe(walkInLines.reduce((sum, line) => sum + Number(line.quantity), 0));
});

test("the sell screen wires one order-type handler and clears only reservation fields", async () => {
  const script = await agent.get("/js/pos.js");
  expect(script.status).toBe(200);

  const handlers = script.text.match(
    /addEventListener\("change", function \(\) \{\s*syncOrderMode/g
  );
  expect(handlers).toHaveLength(1);

  expect(script.text).toContain('reservationSelect.value = ""');
  expect(script.text).toContain('reservationSelect.disabled = !reserved');
  expect(script.text).toContain('orderTypeField.value = "reserved"');
  expect(script.text).toContain("autoGuest");
  expect(script.text).toContain("autoTable");
});
