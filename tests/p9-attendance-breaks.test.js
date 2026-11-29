import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import {
  sequelize,
  Attendance,
  AuditLog,
  User,
  Role,
} from "../models/index.js";
import { csrfFrom, login, createTestUser, uniqueEmail } from "./helpers.js";
import { cleanupFixtures, makeEmployee, todayAt } from "./p3-helpers.js";
import {
  clockIn,
  clockOut,
  correctAttendance,
  startBreak,
  endBreak,
  attendanceRoster,
  recordDisplayStatus,
} from "../services/attendanceService.js";
import { createShift } from "../services/shiftService.js";
import { buildSort } from "../services/sorting.js";
import { hrInstant, localDate } from "../services/hrTime.js";

const TODAY = localDate();
const employeeIds = [];
const userIds = [];
let adminUser;

function track(employee) {
  employeeIds.push(employee.id);
  return employee;
}

beforeAll(async () => {
  const agent = request.agent(app);
  await login(agent, config.admin.email, config.admin.password);
  adminUser = await User.findOne({ where: { email: config.admin.email } });
});

afterAll(async () => {
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("a break subtracts from worked minutes and cannot be started twice", async () => {
  const employee = track(await makeEmployee({ label: "break" }));

  await clockIn({ employeeId: employee.id, at: todayAt("09:00") });
  await startBreak({ employeeId: employee.id, at: todayAt("12:00") });

  let record = await Attendance.findOne({
    where: { employeeId: employee.id, workDate: TODAY },
  });
  expect(record.breakStartedAt).not.toBeNull();
  expect(recordDisplayStatus(record)).toBe("on_break");

  await expect(
    startBreak({ employeeId: employee.id, at: todayAt("12:05") })
  ).rejects.toMatchObject({ status: 409, code: "HR_BREAK_ALREADY_RUNNING" });

  await endBreak({ employeeId: employee.id, at: todayAt("12:30") });
  record = await Attendance.findOne({
    where: { employeeId: employee.id, workDate: TODAY },
  });
  expect(record.breakMinutes).toBe(30);
  expect(record.breakEndedAt).not.toBeNull();

  const out = await clockOut({ employeeId: employee.id, at: todayAt("18:00") });
  expect(out.workedMinutes).toBe(9 * 60 - 30);
  expect(out.breakMinutes).toBe(30);
});

test("a break or clock-out without an open clock-in is refused", async () => {
  const employee = track(await makeEmployee({ label: "noshift" }));

  await expect(
    endBreak({ employeeId: employee.id, at: todayAt("10:00") })
  ).rejects.toMatchObject({ status: 409, code: "HR_NO_CLOCK_IN" });

  await clockIn({ employeeId: employee.id, at: todayAt("09:00") });
  await expect(
    endBreak({ employeeId: employee.id, at: todayAt("10:00") })
  ).rejects.toMatchObject({ status: 409, code: "HR_NO_ACTIVE_BREAK" });

  await clockOut({ employeeId: employee.id, at: todayAt("17:00") });
  await expect(
    startBreak({ employeeId: employee.id, at: todayAt("17:10") })
  ).rejects.toMatchObject({ status: 409, code: "HR_ALREADY_CLOCKED_OUT" });
});

test("an HR correction needs a reason, recalculates totals and is audited", async () => {
  const employee = track(await makeEmployee({ label: "fix" }));
  await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: TODAY,
      startTime: "09:00",
      endTime: "18:00",
      station: "Hot line",
    },
    actorId: adminUser.id,
  });
  await clockIn({ employeeId: employee.id, at: todayAt("09:00") });
  const record = await Attendance.findOne({
    where: { employeeId: employee.id, workDate: TODAY },
  });

  await expect(
    correctAttendance({
      attendanceId: record.id,
      actorId: adminUser.id,
      input: { status: "present", timeIn: "09:15", reason: "no" },
    })
  ).rejects.toMatchObject({ status: 422, code: "HR_REASON_REQUIRED" });

  await correctAttendance({
    attendanceId: record.id,
    actorId: adminUser.id,
    input: {
      status: "present",
      timeIn: "09:15",
      timeOut: "18:00",
      breakMinutes: 15,
      reason: "Terminal was offline at clock-in",
    },
  });

  const fixed = await Attendance.findByPk(record.id);
  expect(fixed.isCorrected).toBe(true);
  expect(fixed.correctedBy).toBe(adminUser.id);
  expect(fixed.lateMinutes).toBe(15);
  expect(fixed.workedMinutes).toBe(8 * 60 + 45 - 15);
  expect(fixed.overtimeMinutes).toBe(0);

  const audit = await AuditLog.findOne({
    where: { action: "attendance.correct", entityId: record.id, entityType: "attendance" },
    order: [["id", "DESC"]],
  });
  expect(audit).not.toBeNull();
  expect(audit.metadata.reason).toBe("Terminal was offline at clock-in");
  expect(audit.metadata.before.status).toBeDefined();
  // 15 minutes late is beyond the 5-minute grace period, so the corrected
  // record is "late" even though the request asked for "present".
  expect(audit.metadata.after.status).toBe("late");
  expect(fixed.status).toBe("late");
});

test("a time-out earlier than the time-in is treated as an overnight shift", async () => {
  const employee = track(await makeEmployee({ label: "overnight" }));
  await clockIn({ employeeId: employee.id, at: todayAt("22:00") });
  const record = await Attendance.findOne({
    where: { employeeId: employee.id, workDate: TODAY },
  });

  await correctAttendance({
    attendanceId: record.id,
    actorId: adminUser.id,
    input: {
      status: "present",
      timeIn: "22:00",
      timeOut: "02:00",
      breakMinutes: 0,
      reason: "Overnight closing shift",
    },
  });

  const fixed = await Attendance.findByPk(record.id);
  expect(fixed.workedMinutes).toBe(240);
  expect(new Date(fixed.timeOut).getTime()).toBeGreaterThan(
    new Date(fixed.timeIn).getTime()
  );
});

test("the dashboard roster distinguishes absent, not-yet and on-break employees", async () => {
  const absentEmployee = track(await makeEmployee({ label: "absent" }));
  const idleEmployee = track(await makeEmployee({ label: "idle" }));
  const breakEmployee = track(await makeEmployee({ label: "onbreak" }));

  await createShift({
    input: {
      employeeId: absentEmployee.id,
      shiftDate: TODAY,
      startTime: "08:00",
      endTime: "09:00",
      station: "Prep",
    },
    actorId: adminUser.id,
  });

  await clockIn({ employeeId: breakEmployee.id, at: todayAt("09:00") });
  await startBreak({ employeeId: breakEmployee.id, at: todayAt("10:00") });

  const roster = await attendanceRoster({ date: TODAY, now: hrInstant(TODAY, "23:00") });
  const status = (employee) =>
    roster.allRows.find((row) => row.employee.id === employee.id)?.status;

  expect(status(absentEmployee)).toBe("absent");
  expect(status(idleEmployee)).toBe("not_yet");
  expect(status(breakEmployee)).toBe("on_break");
  expect(roster.summary.absent).toBeGreaterThanOrEqual(1);
  expect(roster.summary.notYetTimedIn).toBeGreaterThanOrEqual(1);
  expect(roster.summary.onBreak).toBeGreaterThanOrEqual(1);

  const filtered = await attendanceRoster({ date: TODAY, status: "absent" });
  expect(filtered.rows.every((row) => row.status === "absent")).toBe(true);
});

test("attendance CSV export is permissioned and contains the audit columns", async () => {
  const admin = request.agent(app);
  await login(admin, config.admin.email, config.admin.password);
  const csv = await admin.get("/hr/attendance/export.csv");
  expect(csv.status).toBe(200);
  expect(csv.headers["content-type"]).toContain("text/csv");
  expect(csv.text.split("\r\n")[0]).toContain("Work date");
  expect(csv.text.split("\r\n")[0]).toContain("Correction reason");

  const email = uniqueEmail("p9.cashier");
  await createTestUser({ email, roleSlug: "cashier", name: "P9 Cashier" });
  const cashier = request.agent(app);
  await login(cashier, email, "Test#12345");
  expect((await cashier.get("/hr/attendance/export.csv")).status).toBe(403);

  const role = await Role.findOne({ where: { slug: "kitchen_staff" } });
  expect(role).not.toBeNull();
});

test("the dashboard shows the attendance overview to Admin but not to operational roles", async () => {
  const admin = request.agent(app);
  await login(admin, config.admin.email, config.admin.password);
  const page = await admin.get("/dashboard");
  expect(page.status).toBe(200);
  expect(page.text).toContain("Individual attendance");
  expect(page.text).toContain("Not yet timed in");
  expect(page.text.toLowerCase()).not.toContain("salary");

  const email = uniqueEmail("p9.kitchen.dash");
  const user = await createTestUser({ email, roleSlug: "kitchen_staff", name: "P9 Kitchen" });
  userIds.push(user.id);
  const kitchen = request.agent(app);
  await login(kitchen, email, "Test#12345");
  const kitchenPage = await kitchen.get("/dashboard");
  expect(kitchenPage.status).toBe(200);
  expect(kitchenPage.text).not.toContain("Individual attendance");
});

test("sorting is whitelisted: unknown fields fall back instead of reaching SQL", async () => {
  const fallback = buildSort({
    basePath: "/hr/attendance",
    query: { sort: "id;DROP TABLE users", dir: "asc" },
    allowed: {
      date: { order: (dir) => [["workDate", dir.toUpperCase()]] },
      worked: { order: (dir) => [["workedMinutes", dir.toUpperCase()]] },
    },
    defaultKey: "date",
    defaultDir: "desc",
  });
  expect(fallback.key).toBe("date");
  expect(fallback.order).toEqual([["workDate", "DESC"]]);

  const ascending = buildSort({
    basePath: "/hr/attendance",
    query: { sort: "worked", dir: "asc" },
    allowed: {
      worked: { order: (dir) => [["workedMinutes", dir.toUpperCase()]] },
    },
    defaultKey: "worked",
  });
  expect(ascending.order).toEqual([["workedMinutes", "ASC"]]);
  expect(ascending.hrefs.worked).toContain("dir=desc");

  const admin = request.agent(app);
  await login(admin, config.admin.email, config.admin.password);
  // The simplified page exposes a Sort by control that maps onto the same whitelist.
  const page = await admin.get("/hr/attendance?sortBy=name_asc");
  expect(page.status).toBe(200);
  expect(page.text).toContain('value="name_asc" selected');
  expect((await admin.get("/hr/attendance?sort=id;DROP%20TABLE%20users")).status).toBe(200);

  // The same whitelist powers the other operational tables.
  for (const path of [
    "/pos/orders?sort=total&dir=asc",
    "/pos/orders?sort=kitchen&dir=desc",
    "/reservations?sort=guest&dir=asc",
    "/reservations?sort=party&dir=desc",
    "/inventory?sort=quantity&dir=desc",
    "/inventory?sort=category&dir=asc",
    "/hr/employees?sortBy=name_desc",
  ]) {
    const response = await admin.get(path);
    expect({ path, status: response.status }).toEqual({ path, status: 200 });
  }
});

test("a cashier cannot post an attendance correction", async () => {
  const email = uniqueEmail("p9.cashier.correct");
  const user = await createTestUser({ email, roleSlug: "cashier", name: "P9 Cashier 2" });
  userIds.push(user.id);
  const cashier = request.agent(app);
  await login(cashier, email, "Test#12345");
  const { token: csrf } = await csrfFrom(cashier, "/hr/leave/new");
  const response = await cashier
    .post(`/hr/attendance/1/correct`)
    .type("form")
    .send({ _csrf: csrf, status: "present", reason: "Trying to change it" });
  expect(response.status).toBe(403);
});
