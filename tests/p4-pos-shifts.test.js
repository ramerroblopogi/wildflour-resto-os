import {
  sequelize,
  PosShift,
  Payment,
  AuditLog,
} from "../models/index.js";
import {
  PosError,
  openShift,
  closeShift,
  getShiftSummary,
  createOrder,
  recordPayment,
  loadPosSettings,
} from "../services/posService.js";
import {
  makePosUser,
  makePlainUser,
  makeMenuItem,
  openShiftFor,
  cleanupPosFixtures,
} from "./p4-helpers.js";

const employeeIds = [];
const userIds = [];
const menuItemIds = [];

let cashier;
let inactiveCashier;
let manager;
let settings;
let shift;

beforeAll(async () => {
  settings = await loadPosSettings();
  cashier = await makePosUser({ roleSlug: "cashier", label: "shift" });
  inactiveCashier = await makePosUser({
    roleSlug: "cashier",
    employeeStatus: "inactive",
    label: "shiftinactive",
  });
  manager = await makePlainUser({ roleSlug: "administrator" });
  employeeIds.push(cashier.employee.id, inactiveCashier.employee.id);
  userIds.push(cashier.user.id, inactiveCashier.user.id, manager.user.id);
});

afterAll(async () => {
  await cleanupPosFixtures({ employeeIds, userIds, menuItemIds });
  await sequelize.close();
});

test("an account without an employee record cannot open a shift", async () => {
  await expect(openShift({ user: manager.user, openingFloat: 100 })).rejects.toMatchObject({
    code: "NO_EMPLOYEE",
    status: 409,
  });
});

test("an inactive employee cannot open a shift", async () => {
  await expect(
    openShift({ user: inactiveCashier.user, openingFloat: 100 })
  ).rejects.toMatchObject({ code: "INACTIVE_EMPLOYEE", status: 409 });
});

test("an active cashier opens the terminal shift with an opening float", async () => {
  shift = await openShiftFor(cashier.user, 500);

  expect(shift.status).toBe("open");
  expect(shift.terminal).toBe(settings.terminalId);
  expect(shift.employeeId).toBe(cashier.employee.id);
  expect(Number(shift.openingFloat)).toBe(500);

  const stored = await PosShift.findByPk(shift.id);
  expect(stored.status).toBe("open");
});

test("a second open shift on the same terminal is refused by the service", async () => {
  const other = await makePosUser({ roleSlug: "cashier", label: "shiftother" });
  employeeIds.push(other.employee.id);
  userIds.push(other.user.id);

  await expect(openShiftFor(other.user, 200)).rejects.toMatchObject({
    code: "SHIFT_ALREADY_OPEN",
    status: 409,
  });

  expect(await PosShift.count({ where: { status: "open" } })).toBe(1);
});

test("the database itself refuses two open shifts on one terminal", async () => {
  const otherEmployee = inactiveCashier.employee; // any employee id is enough
  await expect(
    PosShift.create({
      employeeId: otherEmployee.id,
      terminal: settings.terminalId,
      openedAt: new Date(),
      openingFloat: 0,
      status: "open",
    })
  ).rejects.toThrow();
});

test("expected cash equals float + cash sales, and refunds are not yet applied", async () => {
  const item = await makeMenuItem({ price: 1120 });
  menuItemIds.push(item.id);
  const order = await createOrder({
    user: cashier.user,
    items: [{ menuItemId: item.id, quantity: 1 }],
    orderType: "takeaway",
  });

  const payment = await recordPayment({
    user: cashier.user,
    orderId: order.id,
    method: "cash",
    amount: Number(order.total),
    tendered: Number(order.total) + 50,
  });

  expect(Number(payment.payment.changeDue)).toBe(50);

  const summary = await getShiftSummary(shift.id);
  expect(summary.cashSales).toBe(Number(order.total));
  expect(summary.expectedCash).toBe(500 + Number(order.total));
  expect(summary.totalSales).toBe(Number(order.total));
  expect(summary.paymentCount).toBe(1);
  expect(summary.orderCount).toBe(1);
});

test("closing the shift stores counted cash, expected cash and the variance", async () => {
  const before = await getShiftSummary(shift.id);
  const counted = before.expectedCash + 10;

  const result = await closeShift({
    user: cashier.user,
    shiftId: shift.id,
    closingCash: counted,
    notes: "Test reconciliation",
  });

  expect(result.shift.status).toBe("closed");
  expect(result.variance).toBe(10);
  expect(Number(result.shift.expectedCash)).toBe(before.expectedCash);
  expect(Number(result.shift.closingCash)).toBe(counted);
  expect(result.shift.closedBy).toBe(cashier.user.id);
});

test("a closed shift cannot be closed twice", async () => {
  await expect(
    closeShift({ user: cashier.user, shiftId: shift.id, closingCash: 0 })
  ).rejects.toMatchObject({ code: "SHIFT_CLOSED", status: 409 });
});

test("a negative counted amount is rejected before any write", async () => {
  const empty = await PosShift.create({
    employeeId: cashier.employee.id,
    terminal: "POS-TEST-2",
    openedAt: new Date(),
    openingFloat: 0,
    status: "closed",
  });

  await expect(
    closeShift({ user: cashier.user, shiftId: empty.id, closingCash: -1 })
  ).rejects.toBeInstanceOf(PosError);
  await empty.reload();
  expect(empty.closingCash).toBeNull();
});

test("opening and closing a shift are both written to the audit log", async () => {
  const rows = await AuditLog.findAll({
    where: { module: "pos", action: ["pos.shift.open", "pos.shift.close"] },
  });
  const actions = rows.map((row) => row.action);
  expect(actions).toContain("pos.shift.open");
  expect(actions).toContain("pos.shift.close");

  const close = rows.find((row) => row.action === "pos.shift.close");
  expect(close.description).toContain("variance");
  expect(close.metadata.variance).toBe(10);
});

test("a payment recorded on a shift is linked to that shift for reconciliation", async () => {
  const summary = await getShiftSummary(shift.id);
  const payments = await Payment.findAll({ where: { shiftId: shift.id } });
  expect(payments).toHaveLength(summary.paymentCount);
  expect(payments.every((payment) => payment.processedBy === cashier.user.id)).toBe(true);
});
