import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import {
  sequelize,
  Attendance,
  Employee,
  User,
} from "../models/index.js";
import { csrfFrom, login, createTestUser, uniqueEmail } from "./helpers.js";
import {
  cleanupFixtures,
  makeEmployee,
  makeEmployeeUser,
  todayAt,
} from "./p3-helpers.js";
import {
  clockIn,
  clockOut,
  derivedAbsences,
  attendanceSummary,
} from "../services/attendanceService.js";
import { createShift } from "../services/shiftService.js";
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
  const signIn = await request.agent(app);
  await login(signIn, config.admin.email, config.admin.password);
  adminUser = await User.findOne({ where: { email: config.admin.email } });
});

afterAll(async () => {
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("clock-in against a scheduled shift records lateness and rejects a duplicate", async () => {
  const employee = track(await makeEmployee({ label: "late" }));
  const shift = await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: TODAY,
      startTime: "09:00",
      endTime: "18:00",
      station: "Hot line",
    },
    actorId: adminUser.id,
  });

  const record = await clockIn({
    employeeId: employee.id,
    at: hrInstant(TODAY, "09:45"),
    actorId: adminUser.id,
  });

  expect(record.workDate).toBe(TODAY);
  expect(record.status).toBe("late");
  expect(record.lateMinutes).toBe(45);
  expect(record.shiftId).toBe(shift.id);
  expect(record.timeIn).not.toBeNull();

  await expect(
    clockIn({ employeeId: employee.id, at: hrInstant(TODAY, "09:50") })
  ).rejects.toMatchObject({ status: 409, code: "HR_ATTENDANCE_DUPLICATE" });

  const stored = await Attendance.findAll({
    where: { employeeId: employee.id, workDate: TODAY },
  });
  expect(stored).toHaveLength(1);
});

test("clock-out stores worked and undertime minutes against the shift end", async () => {
  const employee = track(await makeEmployee({ label: "out" }));
  await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: TODAY,
      startTime: "09:00",
      endTime: "18:00",
    },
    actorId: adminUser.id,
  });

  await clockIn({ employeeId: employee.id, at: hrInstant(TODAY, "09:45") });
  const closed = await clockOut({
    employeeId: employee.id,
    at: hrInstant(TODAY, "17:00"),
    actorId: adminUser.id,
  });

  expect(closed.timeOut).not.toBeNull();
  expect(closed.workedMinutes).toBe(435);
  expect(closed.undertimeMinutes).toBe(60);

  await expect(
    clockOut({ employeeId: employee.id, at: hrInstant(TODAY, "17:30") })
  ).rejects.toMatchObject({ status: 409, code: "HR_ATTENDANCE_DUPLICATE" });
});

test("a clock-in inside the grace period is present, not late", async () => {
  const employee = track(await makeEmployee({ label: "grace" }));

  const record = await clockIn({
    employeeId: employee.id,
    at: hrInstant(TODAY, "08:57"),
  });

  expect(record.status).toBe("present");
  expect(record.lateMinutes).toBe(0);
});

test("clock-out without a clock-in is rejected and writes nothing", async () => {
  const employee = track(await makeEmployee({ label: "noin" }));

  await expect(clockOut({ employeeId: employee.id })).rejects.toMatchObject({
    status: 409,
    code: "HR_NO_CLOCK_IN",
  });
  expect(await Attendance.count({ where: { employeeId: employee.id } })).toBe(0);
});

test("two simultaneous clock-ins produce exactly one attendance row", async () => {
  const employee = track(await makeEmployee({ label: "race" }));
  const at = hrInstant(TODAY, "10:00");

  const results = await Promise.allSettled([
    clockIn({ employeeId: employee.id, at }),
    clockIn({ employeeId: employee.id, at }),
  ]);

  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");

  expect(fulfilled).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect(rejected[0].reason.code).toBe("HR_ATTENDANCE_DUPLICATE");
  expect(
    await Attendance.count({ where: { employeeId: employee.id, workDate: TODAY } })
  ).toBe(1);
});

test("absence is derived from schedules and leave, never fabricated", async () => {
  const absent = track(await makeEmployee({ label: "absent" }));
  const present = track(await makeEmployee({ label: "scheduled" }));

  for (const employee of [absent, present]) {
    await createShift({
      input: {
        employeeId: employee.id,
        shiftDate: TODAY,
        startTime: "06:00",
        endTime: "12:00",
      },
      actorId: adminUser.id,
    });
  }

  await clockIn({ employeeId: present.id, at: hrInstant(TODAY, "07:00") });

  const derived = await derivedAbsences(TODAY);
  const ids = derived.map((employee) => employee.id);

  expect(ids).toContain(absent.id);
  expect(ids).not.toContain(present.id);
  expect(await Attendance.count({ where: { employeeId: absent.id } })).toBe(0);
});

test("daily summary buckets match the stored rows and derived absences", async () => {
  const employee = track(await makeEmployee({ label: "summary" }));
  await clockIn({ employeeId: employee.id, at: hrInstant(TODAY, "09:30") });

  const summary = await attendanceSummary({ from: TODAY, to: TODAY });

  expect(summary.days).toHaveLength(1);
  const day = summary.days[0];
  expect(day.date).toBe(TODAY);
  expect(day.late).toBeGreaterThanOrEqual(1);
  expect(day.absent).toBe((await derivedAbsences(TODAY)).length);

  const stored = await Attendance.count({ where: { workDate: TODAY } });
  expect(day.present + day.late + day.halfDay + day.onLeave + day.absent).toBeGreaterThanOrEqual(
    stored
  );
});

test("the unique attendance index exists in the live schema", async () => {
  const rows = await sequelize.query(
    "SELECT index_name, MAX(non_unique) AS non_unique, " +
      "GROUP_CONCAT(column_name ORDER BY seq_in_index) AS col_list " +
      "FROM information_schema.statistics WHERE table_schema = DATABASE() " +
      "AND table_name = 'attendance' AND index_name = 'attendance_employee_work_date_unique' " +
      "GROUP BY index_name, non_unique",
    { type: "SELECT" }
  );

  expect(rows).toHaveLength(1);
  expect(Number(rows[0].non_unique)).toBe(0);
  expect(rows[0].col_list).toBe("employee_id,work_date");
});

test("HTTP self-service clock-in and clock-out write one audited row", async () => {
  const employee = track(await makeEmployee({ label: "web" }));
  const { user, email, password } = await makeEmployeeUser({
    employee,
    roleSlug: "cashier",
  });
  userIds.push(user.id);

  const agent = request.agent(app);
  await login(agent, email, password);
  const { token } = await csrfFrom(agent, "/hr/me");

  const clockInResponse = await agent
    .post("/hr/attendance/clock-in")
    .type("form")
    .send({ _csrf: token });

  expect(clockInResponse.status).toBe(302);
  expect(clockInResponse.headers.location).toBe("/hr/me");

  const row = await Attendance.findOne({
    where: { employeeId: employee.id, workDate: localDate(new Date()) },
  });
  expect(row).not.toBeNull();
  expect(row.timeIn).not.toBeNull();
  expect(row.recordedBy).toBe(user.id);

  const duplicate = await agent
    .post("/hr/attendance/clock-in")
    .type("form")
    .send({ _csrf: token });
  expect(duplicate.status).toBe(302);
  expect(
    await Attendance.count({
      where: { employeeId: employee.id, workDate: localDate(new Date()) },
    })
  ).toBe(1);

  const clockOutResponse = await agent
    .post("/hr/attendance/clock-out")
    .type("form")
    .send({ _csrf: token });
  expect(clockOutResponse.status).toBe(302);

  await row.reload();
  expect(row.timeOut).not.toBeNull();
  expect(row.workedMinutes).not.toBeNull();
});

test("an authenticated POST without a CSRF token is refused", async () => {
  const employee = track(await makeEmployee({ label: "csrf" }));
  const { user, email, password } = await makeEmployeeUser({
    employee,
    roleSlug: "cashier",
  });
  userIds.push(user.id);

  const agent = request.agent(app);
  await login(agent, email, password);

  const response = await agent
    .post("/hr/attendance/clock-in")
    .type("form")
    .send({});

  expect(response.status).toBe(403);
  expect(await Attendance.count({ where: { employeeId: employee.id } })).toBe(0);
});

test("an inactive employee cannot clock in", async () => {
  const employee = track(await makeEmployee({ label: "inactive", status: "inactive" }));

  await expect(
    clockIn({ employeeId: employee.id, at: hrInstant(TODAY, "09:00") })
  ).rejects.toMatchObject({ status: 409, code: "HR_EMPLOYEE_INACTIVE" });
});

test("an employee without a linked record is refused self-service", async () => {
  const email = uniqueEmail("p3.nolink");
  const user = await createTestUser({ email, roleSlug: "cashier" });
  userIds.push(user.id);

  const agent = request.agent(app);
  await login(agent, email, "Test#12345");

  const response = await agent.get("/hr/me");
  expect(response.status).toBe(403);
  expect(response.text).toContain("not linked to an employee record");
});

void Employee;
