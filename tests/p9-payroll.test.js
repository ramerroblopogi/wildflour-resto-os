import { Op } from "sequelize";
import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import {
  sequelize,
  Attendance,
  AuditLog,
  Employee,
  PayrollAdjustment,
  PayrollItem,
  PayrollPeriod,
  User,
} from "../models/index.js";
import { login, createTestUser, uniqueEmail } from "./helpers.js";
import { cleanupFixtures, makeEmployee, todayAt } from "./p3-helpers.js";
import {
  addAdjustment,
  approvePayroll,
  createPeriod,
  generatePayroll,
  markPaid,
  PAYROLL_STATUSES,
  removeAdjustment,
  submitPayroll,
} from "../services/payrollService.js";
import { clockIn, clockOut } from "../services/attendanceService.js";
import { addDays, hrInstant, localDate } from "../services/hrTime.js";

const TODAY = localDate();
const employeeIds = [];
const userIds = [];
const periodIds = [];
let adminUser;

function track(employee) {
  employeeIds.push(employee.id);
  return employee;
}

function baseInput(overrides = {}) {
  return {
    periodStart: addDays(TODAY, -1),
    periodEnd: TODAY,
    hoursPerDay: 8,
    workingDays: 2,
    overtimeMultiplier: 1.25,
    deductLate: false,
    deductAbsences: false,
    ...overrides,
  };
}

async function makePeriod(overrides = {}) {
  const period = await createPeriod({
    input: baseInput(overrides),
    actorId: adminUser.id,
  });
  periodIds.push(period.id);
  return period;
}

async function workedToday(employee, minutes = 480) {
  await clockIn({ employeeId: employee.id, at: todayAt("09:00") });
  const end = new Date(todayAt("09:00").getTime() + minutes * 60000);
  return clockOut({ employeeId: employee.id, at: end });
}

async function workOn(employee, date, minutes = 480) {
  await clockIn({ employeeId: employee.id, at: hrInstant(date, "09:00") });
  const end = new Date(hrInstant(date, "09:00").getTime() + minutes * 60000);
  return clockOut({ employeeId: employee.id, at: end });
}

beforeAll(async () => {
  const agent = request.agent(app);
  await login(agent, config.admin.email, config.admin.password);
  adminUser = await User.findOne({ where: { email: config.admin.email } });
});

afterAll(async () => {
  if (periodIds.length) {
    const items = await PayrollItem.findAll({
      where: { periodId: { [Op.in]: periodIds } },
      attributes: ["id"],
    });
    const itemIds = items.map((item) => item.id);
    if (itemIds.length) {
      await PayrollAdjustment.destroy({ where: { periodItemId: { [Op.in]: itemIds } } });
    }
    await PayrollItem.destroy({ where: { periodId: { [Op.in]: periodIds } } });
    await PayrollPeriod.destroy({ where: { id: { [Op.in]: periodIds } } });
  }
  await AuditLog.destroy({ where: { action: { [Op.like]: "payroll.%" } } });
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("payroll derives basic pay from attendance and respects adjustments", async () => {
  const employee = track(await makeEmployee({ label: "payroll", extra: { baseRate: 100, payType: "hourly" } }));
  await workedToday(employee, 480);

  const period = await makePeriod();
  const result = await generatePayroll({ periodId: period.id, actorId: adminUser.id });

  const item = result.items.find((row) => row.employeeId === employee.id);
  expect(item).toBeDefined();
  expect(Number(item.basicPay)).toBe(800);
  expect(Number(item.overtimePay)).toBe(0);
  expect(Number(item.grossPay)).toBe(800);
  expect(Number(item.netPay)).toBe(800);
  expect(Number(item.daysWorked)).toBe(1);
  expect(Number(item.hoursWorked)).toBe(8);

  const allowance = await addAdjustment({
    periodId: period.id,
    itemId: item.id,
    input: { kind: "allowance", label: "Meal allowance", amount: 50 },
    actorId: adminUser.id,
  });
  let refreshed = await PayrollItem.findByPk(item.id);
  expect(Number(refreshed.grossPay)).toBe(850);
  expect(Number(refreshed.netPay)).toBe(850);

  await addAdjustment({
    periodId: period.id,
    itemId: item.id,
    input: { kind: "deduction", label: "Cash advance", amount: 25 },
    actorId: adminUser.id,
  });
  refreshed = await PayrollItem.findByPk(item.id);
  expect(Number(refreshed.deductionsTotal)).toBe(25);
  expect(Number(refreshed.netPay)).toBe(825);

  await removeAdjustment({
    periodId: period.id,
    adjustmentId: allowance.id,
    actorId: adminUser.id,
  });
  refreshed = await PayrollItem.findByPk(item.id);
  expect(Number(refreshed.grossPay)).toBe(800);
  expect(Number(refreshed.netPay)).toBe(775);
});

test("missing rates are flagged and block submission instead of being guessed", async () => {
  const employee = track(await makeEmployee({ label: "norate" }));
  const period = await makePeriod({ periodStart: addDays(TODAY, -3), periodEnd: addDays(TODAY, -2) });
  await generatePayroll({ periodId: period.id, actorId: adminUser.id });

  const item = await PayrollItem.findOne({
    where: { periodId: period.id, employeeId: employee.id },
  });
  expect(item.configurationComplete).toBe(false);
  expect(Number(item.baseRate || 0)).toBe(0);
  expect(item.warnings).toContain("No base rate");

  await expect(
    submitPayroll({ periodId: period.id, actorId: adminUser.id })
  ).rejects.toMatchObject({ status: 422, code: "PAYROLL_INCOMPLETE" });
});

test("approval freezes the figures and recomputation is then refused", async () => {
  const employee = track(
    await makeEmployee({ label: "frozen", extra: { baseRate: 100, payType: "hourly" } })
  );
  await workOn(employee, addDays(TODAY, -5), 480);

  const period = await makePeriod({ periodStart: addDays(TODAY, -5), periodEnd: addDays(TODAY, -4) });
  await generatePayroll({ periodId: period.id, actorId: adminUser.id });

  // Keep the run to the fixture employee so submission is not blocked by any
  // pre-existing employee in the shared test database.
  await PayrollItem.destroy({ where: { periodId: period.id, employeeId: { [Op.ne]: employee.id } } });
  await PayrollItem.update(
    { configurationComplete: true, warnings: null },
    { where: { periodId: period.id } }
  );

  await submitPayroll({ periodId: period.id, actorId: adminUser.id });
  await approvePayroll({ periodId: period.id, actorId: adminUser.id });

  const before = await PayrollItem.findOne({
    where: { periodId: period.id, employeeId: employee.id },
  });
  const frozenGross = Number(before.grossPay);
  const snapshot = JSON.parse(before.snapshot);
  expect(snapshot.frozen.grossPay).toBeDefined();
  expect(snapshot.frozen.grossPay).not.toBeUndefined();

  await employee.update({ baseRate: 500 });
  await Attendance.update(
    { workedMinutes: 60 },
    { where: { employeeId: employee.id, workDate: TODAY } }
  );

  const after = await PayrollItem.findOne({ where: { periodId: period.id, employeeId: employee.id } });
  expect(Number(after.grossPay)).toBe(frozenGross);
  expect(after.snapshot).toBe(before.snapshot);

  await expect(
    generatePayroll({ periodId: period.id, actorId: adminUser.id })
  ).rejects.toMatchObject({ status: 409, code: "PAYROLL_LOCKED" });
});

test("payment can be recorded only once and only after approval", async () => {
  const employee = track(await makeEmployee({ label: "paid", extra: { baseRate: 100 } }));
  await workOn(employee, addDays(TODAY, -7), 240);
  const period = await makePeriod({ periodStart: addDays(TODAY, -7), periodEnd: addDays(TODAY, -6) });
  await generatePayroll({ periodId: period.id, actorId: adminUser.id });
  await PayrollItem.destroy({ where: { periodId: period.id, employeeId: { [Op.ne]: employee.id } } });
  await PayrollItem.update({ configurationComplete: true, warnings: null }, { where: { periodId: period.id } });

  await expect(
    markPaid({ periodId: period.id, actorId: adminUser.id })
  ).rejects.toMatchObject({ status: 409, code: "PAYROLL_BAD_TRANSITION" });

  await submitPayroll({ periodId: period.id, actorId: adminUser.id });
  await approvePayroll({ periodId: period.id, actorId: adminUser.id });
  const paid = await markPaid({ periodId: period.id, actorId: adminUser.id });
  expect(paid.status).toBe("paid");

  await expect(
    markPaid({ periodId: period.id, actorId: adminUser.id })
  ).rejects.toMatchObject({ status: 409, code: "PAYROLL_ALREADY_PAID" });

  const stored = await PayrollPeriod.findByPk(period.id);
  expect(stored.status).toBe("paid");
  expect(stored.paidAt).not.toBeNull();
});

test("period configuration, dates and overlaps are validated", async () => {
  await expect(
    createPeriod({
      input: baseInput({ periodStart: TODAY, periodEnd: addDays(TODAY, 1), hoursPerDay: 0 }),
      actorId: adminUser.id,
    })
  ).rejects.toMatchObject({ status: 422, code: "PAYROLL_CONFIG_INCOMPLETE" });

  await expect(
    createPeriod({
      input: baseInput({ periodStart: addDays(TODAY, 10), periodEnd: addDays(TODAY, 9) }),
      actorId: adminUser.id,
    })
  ).rejects.toMatchObject({ status: 422, code: "PAYROLL_INVALID_RANGE" });

  const first = await makePeriod({ periodStart: addDays(TODAY, 20), periodEnd: addDays(TODAY, 25) });
  expect(first.status).toBe("draft");
  expect(PAYROLL_STATUSES).toContain(first.status);

  await expect(
    createPeriod({
      input: baseInput({ periodStart: addDays(TODAY, 22), periodEnd: addDays(TODAY, 23) }),
      actorId: adminUser.id,
    })
  ).rejects.toMatchObject({ status: 409, code: "PAYROLL_OVERLAP" });
});

test("payroll pages are restricted to Admin and HR Staff", async () => {
  const admin = request.agent(app);
  await login(admin, config.admin.email, config.admin.password);
  const page = await admin.get("/hr/payroll");
  expect(page.status).toBe(200);
  expect(page.text).toContain("New payroll period");

  const kitchenEmail = uniqueEmail("p9.payroll.kitchen");
  const kitchenUser = await createTestUser({
    email: kitchenEmail,
    roleSlug: "kitchen_staff",
    name: "P9 Kitchen payroll",
  });
  userIds.push(kitchenUser.id);
  const kitchen = request.agent(app);
  await login(kitchen, kitchenEmail, "Test#12345");
  expect((await kitchen.get("/hr/payroll")).status).toBe(403);
  expect((await kitchen.get("/kitchen")).status).toBe(200);

  const cashierEmail = uniqueEmail("p9.payroll.cashier");
  const cashierUser = await createTestUser({
    email: cashierEmail,
    roleSlug: "cashier",
    name: "P9 Cashier payroll",
  });
  userIds.push(cashierUser.id);
  const cashier = request.agent(app);
  await login(cashier, cashierEmail, "Test#12345");
  expect((await cashier.get("/hr/payroll")).status).toBe(403);
  expect((await cashier.get("/hr/payroll/1")).status).toBe(403);
});

test("the period page, payslip and CSV render with real figures", async () => {
  const employee = track(
    await makeEmployee({ label: "render", extra: { baseRate: 120, payType: "daily" } })
  );
  await workOn(employee, addDays(TODAY, -8), 480);
  const period = await makePeriod({ periodStart: addDays(TODAY, -9), periodEnd: addDays(TODAY, -8) });
  const generated = await generatePayroll({ periodId: period.id, actorId: adminUser.id });
  const item = generated.items.find((row) => row.employeeId === employee.id);
  expect(Number(item.basicPay)).toBe(120);

  const admin = request.agent(app);
  await login(admin, config.admin.email, config.admin.password);

  const show = await admin.get(`/hr/payroll/${period.id}`);
  expect(show.status).toBe(200);
  expect(show.text).toContain(period.code);
  expect(show.text).toContain(employee.lastName);

  const payslip = await admin.get(`/hr/payroll/${period.id}/payslips/${item.id}`);
  expect(payslip.status).toBe(200);
  expect(payslip.text).toContain("Print / save as PDF");
  expect(payslip.text).toContain("Net pay");

  const csv = await admin.get(`/hr/payroll/${period.id}/export.csv`);
  expect(csv.status).toBe(200);
  expect(csv.headers["content-type"]).toContain("text/csv");
  expect(csv.text).toContain(employee.employeeNo);
});
