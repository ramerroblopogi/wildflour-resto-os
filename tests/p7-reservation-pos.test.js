import {
  sequelize,
  Reservation,
  ReservationTable,
  ReservationStatusHistory,
  RestaurantTable,
  PosOrder,
  StockMovement,
  Recipe,
  MenuItem,
  InventoryItem,
  User,
  Employee,
  AuditLog,
} from "../models/index.js";
import {
  createOrder,
  recordPayment,
  applyDiscount,
  decideDiscount,
} from "../services/posService.js";
import { createItem, saveRecipe } from "../services/inventoryService.js";
import { makePosUser, makePlainUser, makeMenuItem, openShiftFor } from "./p4-helpers.js";

const suffix = `${Date.now()}`;
const employeeIds = [];
const userIds = [];
const menuItemIds = [];
const inventoryIds = [];
const tableIds = [];
const reservationIds = [];

let cashier;
let admin;
let menuItem;
let inventoryItem;

beforeAll(async () => {
  cashier = await makePosUser({ roleSlug: "cashier", label: "respos" });
  admin = await makePlainUser({ roleSlug: "administrator" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id, admin.user.id);
  await openShiftFor(cashier.user, 0);

  menuItem = await makeMenuItem({
    price: 600,
    name: `P7 Reservation Item ${suffix}`,
  });
  menuItemIds.push(menuItem.id);
  inventoryItem = await createItem({
    input: {
      name: `P7 Ingredient ${suffix}`,
      sku: `P7-ING-${suffix}`,
      unit: "g",
      quantityOnHand: 50,
      reorderThreshold: 5,
    },
    user: admin.user,
  });
  inventoryIds.push(inventoryItem.id);
  await saveRecipe({
    menuItemId: menuItem.id,
    lines: [{ inventoryItemId: inventoryItem.id, quantity: 4 }],
    user: admin.user,
  });
});

afterAll(async () => {
  const orders = await PosOrder.findAll({
    where: { cashierEmployeeId: cashier.employee.id },
    attributes: ["id"],
  });
  if (orders.length) {
    await PosOrder.destroy({ where: { id: orders.map((row) => row.id) } });
  }
  if (reservationIds.length) {
    await ReservationStatusHistory.destroy({
      where: { reservationId: reservationIds },
    });
    await ReservationTable.destroy({ where: { reservationId: reservationIds } });
    await Reservation.destroy({ where: { id: reservationIds } });
  }
  await sequelize.query(
    `DELETE FROM pos_shifts WHERE employee_id = ${Number(cashier.employee.id)}`
  );
  if (tableIds.length) await RestaurantTable.destroy({ where: { id: tableIds } });
  if (inventoryIds.length) {
    await StockMovement.destroy({ where: { inventoryItemId: inventoryIds } });
    await Recipe.destroy({ where: { inventoryItemId: inventoryIds } });
  }
  if (menuItemIds.length) await Recipe.destroy({ where: { menuItemId: menuItemIds } });
  if (userIds.length) await AuditLog.destroy({ where: { userId: userIds } });
  if (employeeIds.length) await Employee.destroy({ where: { id: employeeIds } });
  if (userIds.length) await User.destroy({ where: { id: userIds } });
  if (menuItemIds.length) await MenuItem.destroy({ where: { id: menuItemIds } });
  if (inventoryIds.length) await InventoryItem.destroy({ where: { id: inventoryIds } });
  await sequelize.close();
});

async function seatedReservation({ label, partySize = 2 }) {
  const table = await RestaurantTable.create({
    label: `${label}-${suffix}`,
    capacity: 4,
    status: "occupied",
  });
  tableIds.push(table.id);

  const reservation = await Reservation.create({
    code: `${label}-${suffix}`,
    guestName: `Guest ${label}`,
    partySize,
    reservationDate: "2027-09-15",
    reservationTime: "19:00",
    durationMinutes: 90,
    tableId: table.id,
    status: "seated",
    source: "staff",
    seatedAt: new Date(),
  });
  reservationIds.push(reservation.id);
  await ReservationTable.create({ reservationId: reservation.id, tableId: table.id });
  return { table, reservation };
}

test("paying a reservation-linked order completes the booking and releases its table", async () => {
  const { table, reservation } = await seatedReservation({ label: "P7-PAID" });

  const order = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: menuItem.id, quantity: 2 }],
    reservationId: reservation.id,
  });
  expect(order.reservationId).toBe(reservation.id);
  expect(Number((await InventoryItem.findByPk(inventoryItem.id)).quantityOnHand)).toBe(50);

  // The table is still held while the order is unpaid.
  expect((await Reservation.findByPk(reservation.id)).status).toBe("seated");
  expect((await RestaurantTable.findByPk(table.id)).status).toBe("occupied");

  await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(order.total),
    tendered: Number(order.total),
  });

  const completed = await Reservation.findByPk(reservation.id);
  expect(completed.status).toBe("completed");
  expect(completed.completedAt).toBeTruthy();

  const released = await RestaurantTable.findByPk(table.id);
  expect(released.status).toBe("available");

  const history = await ReservationStatusHistory.findOne({
    where: { reservationId: reservation.id, toStatus: "completed" },
  });
  expect(history).toBeTruthy();
  expect(history.fromStatus).toBe("seated");

  // Recipe consumption happened in the same transaction.
  expect(Number((await InventoryItem.findByPk(inventoryItem.id)).quantityOnHand)).toBe(42);
});

test("an unpaid reservation-linked order leaves the booking seated", async () => {
  const { table, reservation } = await seatedReservation({ label: "P7-OPEN" });

  await createOrder({
    user: cashier.user,
    items: [{ menuItemId: menuItem.id, quantity: 1 }],
    reservationId: reservation.id,
  });

  expect((await Reservation.findByPk(reservation.id)).status).toBe("seated");
  expect((await RestaurantTable.findByPk(table.id)).status).toBe("occupied");
});

test("the cashier who captured an order cannot approve its own discount", async () => {
  const order = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: menuItem.id, quantity: 1 }],
    orderType: "takeaway",
  });
  await applyDiscount({
    user: cashier.user,
    orderId: order.id,
    discountType: "senior",
    reference: "SC-P7-0001",
    holderName: "P7 Guest",
  });

  await expect(
    decideDiscount({
      user: cashier.user,
      orderId: order.id,
      decision: "approve",
    })
  ).rejects.toMatchObject({ code: "SELF_APPROVAL_BLOCKED", status: 403 });

  const approved = await decideDiscount({
    user: admin.user,
    orderId: order.id,
    decision: "approve",
  });
  expect(approved.discountStatus).toBe("approved");
  expect(approved.discountApprovedBy).toBe(admin.user.id);
});
