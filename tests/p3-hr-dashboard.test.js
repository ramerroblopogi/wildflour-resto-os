import request from "supertest";
import { Op } from "sequelize";
import app from "../index.js";
import {
  sequelize,
  Employee,
  Attendance,
  LeaveRequest,
  Shift,
  AuditLog,
} from "../models/index.js";
import { createTestUser, login, uniqueEmail } from "./helpers.js";
import { cleanupFixtures, makeEmployee, todayAt } from "./p3-helpers.js";
import { hrDashboard } from "../services/hrDashboardService.js";
import { clockIn, derivedAbsences, employeesOnApprovedLeave } from "../services/attendanceService.js";
import { createShift } from "../services/shiftService.js";
import { requestLeave, decideLeave } from "../services/leaveService.js";
import { localDate, addDays } from "../services/hrTime.js";

const TODAY = localDate();
const employeeIds = [];
const userIds = [];

let hrAgent;
let hrUser;
let managerUser;

beforeAll(async () => {
  const hrEmail = uniqueEmail("p3.dash.hr");
  hrUser = await createTestUser({ email: hrEmail, roleSlug: "hr_staff", name: "P3 Dash HR" });
  userIds.push(hrUser.id);
  hrAgent = request.agent(app);
  await login(hrAgent, hrEmail, "Test#12345");

  const managerEmail = uniqueEmail("p3.dash.manager");
  managerUser = await createTestUser({
    email: managerEmail,
    roleSlug: "administrator",
    name: "P3 Dash Manager",
  });
  userIds.push(managerUser.id);

  const absent = await makeEmployee({ label: "dashabsent" });
  employeeIds.push(absent.id);
  await createShift({
    input: {
      employeeId: absent.id,
      shiftDate: TODAY,
      startTime: "06:00",
      endTime: "12:00",
    },
    actorId: hrUser.id,
  });

  const present = await makeEmployee({ label: "dashpresent" });
  employeeIds.push(present.id);
  await clockIn({ employeeId: present.id, at: todayAt("08:00"), actorId: hrUser.id });

  const onLeave = await makeEmployee({ label: "dashleave" });
  employeeIds.push(onLeave.id);
  const leave = await requestLeave({
    employeeId: onLeave.id,
    input: { leaveType: "vacation", startDate: TODAY, endDate: TODAY },
    actorId: hrUser.id,
  });
  await decideLeave({ id: leave.id, decision: "approve", actorUser: managerUser });
});

afterAll(async () => {
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("each dashboard figure equals an independent database query", async () => {
  const dashboard = await hrDashboard();

  const [
    activeEmployees,
    presentRows,
    lateRows,
    pendingLeave,
    upcomingShiftRows,
    distinctOnLeave,
  ] = await Promise.all([
    Employee.count({ where: { status: "active" } }),
    Attendance.count({
      where: {
        workDate: TODAY,
        timeIn: { [Op.ne]: null },
        status: { [Op.in]: ["present", "late", "half_day", "on_leave"] },
      },
    }),
    Attendance.count({ where: { workDate: TODAY, lateMinutes: { [Op.gt]: 0 } } }),
    LeaveRequest.count({ where: { status: "pending" } }),
    Shift.count({
      where: {
        shiftDate: { [Op.between]: [TODAY, addDays(TODAY, 7)] },
        status: "scheduled",
      },
    }),
    employeesOnApprovedLeave(TODAY),
  ]);

  expect(dashboard.today).toBe(TODAY);
  expect(dashboard.timezone).toBe("Asia/Manila");

  expect(dashboard.totals.totalActiveEmployees).toBe(activeEmployees);
  expect(dashboard.totals.presentToday).toBe(presentRows);
  expect(dashboard.totals.lateToday).toBe(lateRows);
  expect(dashboard.totals.absentToday).toBe((await derivedAbsences(TODAY)).length);
  expect(dashboard.totals.onLeaveToday).toBe(distinctOnLeave);
  expect(dashboard.totals.pendingLeaveRequests).toBe(pendingLeave);
  expect(dashboard.totals.upcomingShifts).toBe(Math.min(8, upcomingShiftRows));
});

test("the dashboard counts an employee with a shift and no clock-in as absent", async () => {
  const absent = employeeIds.length
    ? await Employee.findOne({ where: { firstName: "P3dashabsent" } })
    : null;

  expect(absent).not.toBeNull();
  const dashboard = await hrDashboard();
  const ids = dashboard.absentEmployees.map((employee) => employee.id);
  expect(ids).toContain(absent.id);
});

test("an employee on approved leave today is counted once and not as absent", async () => {
  const onLeave = await Employee.findOne({ where: { firstName: "P3dashleave" } });
  expect(onLeave).not.toBeNull();

  const shiftCount = await Shift.count({
    where: { employeeId: onLeave.id, shiftDate: TODAY },
  });
  expect(shiftCount).toBe(0);

  const dashboard = await hrDashboard();
  const absentIds = dashboard.absentEmployees.map((employee) => employee.id);
  expect(absentIds).not.toContain(onLeave.id);

  const leaveRows = dashboard.onLeaveRows.map((row) => row.employeeId);
  expect(leaveRows).toContain(onLeave.id);
});

test("the HR dashboard page renders the same live values", async () => {
  const dashboard = await hrDashboard();
  const response = await hrAgent.get("/hr");

  expect(response.status).toBe(200);
  expect(response.text).toContain("HR overview");
  expect(response.text).toContain("Asia/Manila");
  expect(response.text).toContain(`>${dashboard.totals.totalActiveEmployees}<`);
  expect(response.text).toContain(`>${dashboard.totals.presentToday}<`);
  expect(response.text).toContain("Pending leave requests");
});

test("clock-in and shift actions produced audit rows", async () => {
  const clockEntry = await AuditLog.findOne({
    where: { module: "hr", action: "attendance.clock_in" },
  });
  expect(clockEntry).not.toBeNull();

  const shiftEntry = await AuditLog.findOne({
    where: { module: "hr", action: "shift.create" },
  });
  expect(shiftEntry).not.toBeNull();

  const leaveEntry = await AuditLog.findOne({
    where: { module: "hr", action: "leave.approve" },
  });
  expect(leaveEntry).not.toBeNull();
});

test("a role without hr.view cannot open the dashboard", async () => {
  const email = uniqueEmail("p3.dash.host");
  const host = await createTestUser({ email, roleSlug: "host" });
  userIds.push(host.id);

  const agent = request.agent(app);
  await login(agent, email, "Test#12345");

  const response = await agent.get("/hr");
  expect(response.status).toBe(403);
  expect(response.text).toContain("Access denied");
});
