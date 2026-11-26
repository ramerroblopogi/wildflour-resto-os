import request from "supertest";
import app from "../index.js";
import {
  sequelize,
  Shift,
  User,
} from "../models/index.js";
import { csrfFrom, login, createTestUser, uniqueEmail } from "./helpers.js";
import { cleanupFixtures, makeEmployee } from "./p3-helpers.js";
import { createShift, updateShift, cancelShift } from "../services/shiftService.js";

const SHIFT_DATE = "2027-06-10";
const RACE_DATE = "2027-06-20";
const employeeIds = [];
const userIds = [];

let hrAgent;
let hrUser;

function track(employee) {
  employeeIds.push(employee.id);
  return employee;
}

beforeAll(async () => {
  const email = uniqueEmail("p3.shift.hr");
  hrUser = await createTestUser({ email, roleSlug: "hr_staff", name: "P3 Shift HR" });
  userIds.push(hrUser.id);

  hrAgent = request.agent(app);
  const signIn = await login(hrAgent, email, "Test#12345");
  expect(signIn.status).toBe(302);
});

afterAll(async () => {
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("HR staff schedules a shift over HTTP and it is audited", async () => {
  const employee = track(await makeEmployee({ label: "sched" }));
  const { token } = await csrfFrom(hrAgent, "/hr/shifts/new");

  const response = await hrAgent
    .post("/hr/shifts")
    .type("form")
    .send({
      _csrf: token,
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "09:00",
      endTime: "13:00",
      station: "Pastry",
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toContain("/hr/shifts/schedule");

  const shifts = await Shift.findAll({
    where: { employeeId: employee.id, shiftDate: SHIFT_DATE },
  });
  expect(shifts).toHaveLength(1);
  expect(shifts[0].status).toBe("scheduled");
  expect(String(shifts[0].startTime)).toMatch(/^09:00/);
  expect(shifts[0].createdBy).toBe(hrUser.id);
});

test("an overlapping shift for the same employee is rejected", async () => {
  const employee = track(await makeEmployee({ label: "overlap" }));
  const first = await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "09:00",
      endTime: "13:00",
    },
    actorId: hrUser.id,
  });

  const { token } = await csrfFrom(hrAgent, "/hr/shifts/new");
  const response = await hrAgent
    .post("/hr/shifts")
    .type("form")
    .send({
      _csrf: token,
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "12:00",
      endTime: "16:00",
    });

  expect(response.status).toBe(409);
  expect(response.text).toContain("overlaps an existing shift");
  expect(
    await Shift.count({ where: { employeeId: employee.id, shiftDate: SHIFT_DATE } })
  ).toBe(1);

  const adjacent = await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "13:00",
      endTime: "17:00",
    },
    actorId: hrUser.id,
  });
  expect(adjacent.id).not.toBe(first.id);

  const other = track(await makeEmployee({ label: "other" }));
  const parallel = await createShift({
    input: {
      employeeId: other.id,
      shiftDate: SHIFT_DATE,
      startTime: "09:00",
      endTime: "13:00",
    },
    actorId: hrUser.id,
  });
  expect(parallel.employeeId).toBe(other.id);
});

test("a shift whose end is not after its start is refused", async () => {
  const employee = track(await makeEmployee({ label: "badt" }));
  const { token } = await csrfFrom(hrAgent, "/hr/shifts/new");

  const response = await hrAgent
    .post("/hr/shifts")
    .type("form")
    .send({
      _csrf: token,
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "17:00",
      endTime: "09:00",
    });

  expect(response.status).toBe(422);
  expect(response.text).toContain("End time must be after start time");
  expect(await Shift.count({ where: { employeeId: employee.id } })).toBe(0);
});

test("rescheduling into an overlap is refused and leaves the row unchanged", async () => {
  const employee = track(await makeEmployee({ label: "ressched" }));
  const morning = await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "08:00",
      endTime: "12:00",
    },
    actorId: hrUser.id,
  });
  const afternoon = await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "13:00",
      endTime: "17:00",
    },
    actorId: hrUser.id,
  });

  await expect(
    updateShift({
      id: afternoon.id,
      input: {
        employeeId: employee.id,
        shiftDate: SHIFT_DATE,
        startTime: "11:00",
        endTime: "15:00",
      },
      actorId: hrUser.id,
    })
  ).rejects.toMatchObject({ status: 409, code: "HR_SHIFT_OVERLAP" });

  await afternoon.reload();
  expect(String(afternoon.startTime)).toMatch(/^13:00/);

  const moved = await updateShift({
    id: afternoon.id,
    input: {
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "12:00",
      endTime: "16:00",
    },
    actorId: hrUser.id,
  });
  expect(String(moved.startTime)).toMatch(/^12:00/);
  expect(morning.id).not.toBe(moved.id);
});

test("cancelling a shift keeps the row and blocks further edits", async () => {
  const employee = track(await makeEmployee({ label: "cancel" }));
  const shift = await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "09:00",
      endTime: "13:00",
    },
    actorId: hrUser.id,
  });

  const cancelled = await cancelShift({
    id: shift.id,
    reason: "Employee swapped days",
    actorId: hrUser.id,
  });
  expect(cancelled.status).toBe("cancelled");
  expect(cancelled.notes).toContain("swapped");

  await expect(
    updateShift({
      id: shift.id,
      input: {
        employeeId: employee.id,
        shiftDate: SHIFT_DATE,
        startTime: "10:00",
        endTime: "14:00",
      },
      actorId: hrUser.id,
    })
  ).rejects.toMatchObject({ status: 409, code: "HR_SHIFT_CANCELLED" });

  await expect(
    cancelShift({ id: shift.id, actorId: hrUser.id })
  ).rejects.toMatchObject({ status: 409, code: "HR_SHIFT_INVALID_TRANSITION" });

  expect(await Shift.count({ where: { id: shift.id } })).toBe(1);
});

test("two simultaneous identical shifts produce exactly one row", async () => {
  const employee = track(await makeEmployee({ label: "race" }));
  const input = {
    employeeId: employee.id,
    shiftDate: RACE_DATE,
    startTime: "09:00",
    endTime: "13:00",
  };

  const results = await Promise.allSettled([
    createShift({ input, actorId: hrUser.id }),
    createShift({ input, actorId: hrUser.id }),
  ]);

  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");

  expect(fulfilled).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect(rejected[0].reason.code).toBe("HR_SHIFT_OVERLAP");
  expect(
    await Shift.count({ where: { employeeId: employee.id, shiftDate: RACE_DATE } })
  ).toBe(1);
});

test("the weekly schedule page renders shifts for the selected week", async () => {
  const employee = track(await makeEmployee({ label: "week" }));
  await createShift({
    input: {
      employeeId: employee.id,
      shiftDate: SHIFT_DATE,
      startTime: "09:00",
      endTime: "13:00",
    },
    actorId: hrUser.id,
  });

  const response = await hrAgent.get(`/hr/shifts/schedule?weekOf=${SHIFT_DATE}`);
  expect(response.status).toBe(200);
  expect(response.text).toContain(employee.lastName);
  expect(response.text).toContain("Weekly schedule");
});

test("a non-HR role cannot create a shift", async () => {
  const email = uniqueEmail("p3.shift.host");
  const host = await createTestUser({ email, roleSlug: "host" });
  userIds.push(host.id);
  const agent = request.agent(app);
  await login(agent, email, "Test#12345");

  const response = await agent.get("/hr/shifts/new");
  expect(response.status).toBe(403);
});
