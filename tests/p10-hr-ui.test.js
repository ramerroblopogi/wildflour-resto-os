import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import { sequelize, Attendance, AuditLog, Employee, User } from "../models/index.js";
import { csrfFrom, login } from "./helpers.js";
import { cleanupFixtures, makeEmployee, makeEmployeeUser } from "./p3-helpers.js";
import { addDays, localDate } from "../services/hrTime.js";

const TODAY = localDate();
const YESTERDAY = addDays(TODAY, -1);
const employeeIds = [];
const userIds = [];

let adminAgent;
let cashierAgent;

function track(employee) {
  employeeIds.push(employee.id);
  return employee;
}

async function attendanceRow(employee, { workDate, timeIn = "09:00", timeOut = "18:00" }) {
  return Attendance.create({
    employeeId: employee.id,
    workDate,
    timeIn: new Date(`${workDate}T${timeIn}:00+08:00`),
    timeOut: new Date(`${workDate}T${timeOut}:00+08:00`),
    status: "present",
    workedMinutes: 480,
  });
}

beforeAll(async () => {
  adminAgent = request.agent(app);
  const signedIn = await login(adminAgent, config.admin.email, config.admin.password);
  expect(signedIn.status).toBe(302);

  const cashierEmployee = track(await makeEmployee({ label: "ui-cashier" }));
  const cashier = await makeEmployeeUser({ employee: cashierEmployee, roleSlug: "cashier" });
  userIds.push(cashier.user.id);
  cashierAgent = request.agent(app);
  const cashierSignIn = await login(cashierAgent, cashier.email, "Test#12345");
  expect(cashierSignIn.status).toBe(302);
});

afterAll(async () => {
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("HR navigation exposes exactly three primary sections", async () => {
  const response = await adminAgent.get("/hr/attendance");
  expect(response.status).toBe(200);

  expect(response.text).toContain('href="/hr/employees"');
  expect(response.text).toContain('href="/hr/attendance"');
  expect(response.text).toContain('href="/hr/payroll"');

  expect(response.text).not.toMatch(/wf-nav-item[^>]*href="\/hr\/shifts/);
  expect(response.text).not.toMatch(/wf-nav-item[^>]*href="\/hr\/leave/);
  expect(response.text).not.toMatch(/wf-nav-item[^>]*href="\/hr\/me"/);
  expect(response.text).not.toMatch(/wf-nav-item[^>]*href="\/hr"/);
  // The old duplicated in-page nav is gone: only the sidebar carries these.
  expect((response.text.match(/class="wf-nav-item[^"]*" href="\/hr\/attendance"/g) || []).length).toBe(1);
});

test("the attendance page is a simple records table with a focused toolbar", async () => {
  const employee = track(await makeEmployee({ label: "ui-table" }));
  await attendanceRow(employee, { workDate: TODAY });

  const response = await adminAgent.get(`/hr/attendance?date=${TODAY}`);
  expect(response.status).toBe(200);
  const html = response.text;

  expect(html).toContain("Present today");
  expect(html).toContain("Late today");
  expect(html).toContain("Absent today");

  expect(html).toContain('name="q"');
  expect(html).toContain('name="date"');
  expect(html).toContain('name="status"');
  expect(html).toContain('name="sortBy"');
  expect(html).toContain("Employee name A–Z");
  expect(html).toContain("Employee name Z–A");
  expect(html).toContain("Date newest first");
  expect(html).toContain("Date oldest first");
  expect(html).toContain(">On break<");

  for (const header of [
    "Employee name",
    "Attendance date",
    "Time in",
    "Time out",
    "Total working hours",
    "Status",
    "Actions",
  ]) {
    expect(html).toContain(`>${header}<`);
  }

  expect(html).not.toContain("/correct");
  expect(html).not.toContain("Daily summary");
});

test("search, date filter and name sorting run through the secure backend", async () => {
  const suffix = `${Date.now()}`.slice(-6);
  const alpha = track(await makeEmployee({ label: `ui-a${suffix}` }));
  const zulu = track(await makeEmployee({ label: `ui-z${suffix}` }));
  await alpha.update({ lastName: `Sortui${suffix}A` });
  await zulu.update({ lastName: `Sortui${suffix}Z` });
  await attendanceRow(alpha, { workDate: TODAY });
  await attendanceRow(zulu, { workDate: YESTERDAY });

  const search = await adminAgent.get(`/hr/attendance?q=Sortui${suffix}`);
  expect(search.status).toBe(200);
  expect(search.text).toContain(`Sortui${suffix}A`);
  expect(search.text).toContain(`Sortui${suffix}Z`);

  const yesterday = await adminAgent.get(`/hr/attendance?q=Sortui${suffix}&date=${YESTERDAY}`);
  expect(yesterday.text).toContain(`Sortui${suffix}Z`);
  expect(yesterday.text).not.toContain(`Sortui${suffix}A`);

  const today = await adminAgent.get(`/hr/attendance?q=Sortui${suffix}&date=${TODAY}`);
  expect(today.text).toContain(`Sortui${suffix}A`);
  expect(today.text).not.toContain(`Sortui${suffix}Z`);

  const asc = await adminAgent.get(`/hr/attendance?q=Sortui${suffix}&sortBy=name_asc`);
  expect(asc.text.indexOf(`Sortui${suffix}A`)).toBeLessThan(asc.text.indexOf(`Sortui${suffix}Z`));

  const desc = await adminAgent.get(`/hr/attendance?q=Sortui${suffix}&sortBy=name_desc`);
  expect(desc.text.indexOf(`Sortui${suffix}Z`)).toBeLessThan(desc.text.indexOf(`Sortui${suffix}A`));

  // An unknown sort still falls back to the whitelisted default.
  const tampered = await adminAgent.get(`/hr/attendance?sortBy=id;DROP%20TABLE%20users`);
  expect(tampered.status).toBe(200);
});

test("the attendance record page holds the correction form and is HR-only", async () => {
  const employee = track(await makeEmployee({ label: "ui-record" }));
  const record = await attendanceRow(employee, { workDate: TODAY, timeIn: "09:12", timeOut: "17:40" });

  const page = await adminAgent.get(`/hr/attendance/${record.id}`);
  expect(page.status).toBe(200);
  expect(page.text).toContain("Edit attendance record");
  expect(page.text).toContain(`action="/hr/attendance/${record.id}/correct"`);
  expect(page.text).toContain("Reason for correction (required)");
  expect(page.text).toContain("Total working hours");
  expect(page.text).toContain("8h 00m");
  expect(page.text).toContain("09:12");
  expect(page.text).toContain("17:40");

  const denied = await cashierAgent.get(`/hr/attendance/${record.id}`);
  expect(denied.status).toBe(403);

  const list = await adminAgent.get("/hr/attendance");
  expect(list.text).not.toContain(`/hr/attendance/${record.id}/correct`);

  const missing = await adminAgent.get("/hr/attendance/99999999");
  expect(missing.status).toBe(302);
  expect(missing.headers.location).toBe("/hr/attendance");
});

test("a correction saves from the record page, needs a reason and is audited", async () => {
  const employee = track(await makeEmployee({ label: "ui-fix" }));
  const record = await attendanceRow(employee, { workDate: TODAY });

  const { token } = await csrfFrom(adminAgent, `/hr/attendance/${record.id}`);

  const noReason = await adminAgent
    .post(`/hr/attendance/${record.id}/correct`)
    .type("form")
    .send({ _csrf: token, status: "present", timeIn: "09:00", timeOut: "18:30", breakMinutes: "0", reason: "" });
  expect(noReason.status).toBe(302);
  const untouched = await Attendance.findByPk(record.id);
  expect(untouched.isCorrected).toBe(false);

  const saved = await adminAgent
    .post(`/hr/attendance/${record.id}/correct`)
    .type("form")
    .send({
      _csrf: token,
      status: "present",
      timeIn: "09:00",
      timeOut: "18:30",
      breakMinutes: "30",
      notes: "Verified with the floor manager",
      reason: "Forgot to clock out after closing",
    });
  expect(saved.status).toBe(302);

  const corrected = await Attendance.findByPk(record.id);
  expect(corrected.isCorrected).toBe(true);
  expect(corrected.breakMinutes).toBe(30);

  const audit = await AuditLog.findOne({
    where: { action: "attendance.correct", entityType: "attendance", entityId: record.id },
  });
  expect(audit).toBeTruthy();
  expect(audit.metadata.reason).toBe("Forgot to clock out after closing");
  expect(audit.metadata.before).toBeTruthy();
  expect(audit.metadata.after).toBeTruthy();
});

test("the employee list keeps the five agreed columns and no payroll figures", async () => {
  const employee = track(await makeEmployee({ label: "ui-directory" }));
  await employee.update({ payType: "hourly", baseRate: 250 });

  const response = await adminAgent.get("/hr/employees");
  expect(response.status).toBe(200);
  const html = response.text;

  for (const header of [
    "Employee name",
    "Employee ID",
    "Position",
    "Department",
    "Employment status",
  ]) {
    expect(html).toContain(`>${header}<`);
  }
  expect(html).toContain("Add employee");
  expect(html).toContain("View details");
  expect(html).toContain('name="sortBy"');

  expect(html).not.toContain("250.00");
  expect(html).not.toContain("Basic pay");
  expect(html).not.toContain("Net pay");
});

test("payroll keeps its workflow while advanced setup is folded away", async () => {
  const response = await adminAgent.get("/hr/payroll");
  expect(response.status).toBe(200);
  const html = response.text;

  expect(html).toContain("New payroll period");
  expect(html).toContain("wf-details-summary");
  expect(html).toContain("Payroll periods");
  expect(html.indexOf("wf-details-summary")).toBeLessThan(html.indexOf('action="/hr/payroll"'));
  expect(html).toContain("Create draft");

  const staff = await Employee.findOne({ where: { id: employeeIds[0] } });
  expect(staff).toBeTruthy();
  const user = await User.findOne({ where: { id: userIds[0] } });
  expect(user).toBeTruthy();
});
