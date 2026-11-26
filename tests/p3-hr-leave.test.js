import request from "supertest";
import app from "../index.js";
import {
  sequelize,
  LeaveType,
  LeaveRequest,
  AuditLog,
  User,
} from "../models/index.js";
import { csrfFrom, login, createTestUser, uniqueEmail } from "./helpers.js";
import {
  cleanupFixtures,
  makeEmployee,
  makeEmployeeUser,
  uniqueSuffix,
} from "./p3-helpers.js";
import {
  cancelLeave,
  decideLeave,
  leaveBalances,
  listLeaveTypes,
  requestLeave,
} from "../services/leaveService.js";

const employeeIds = [];
const userIds = [];

let hrAgent;
let hrUser;
let managerAgent;
let managerUser;
let typeCode;

function track(employee) {
  employeeIds.push(employee.id);
  return employee;
}

beforeAll(async () => {
  const hrEmail = uniqueEmail("p3.leave.hr");
  hrUser = await createTestUser({ email: hrEmail, roleSlug: "hr_staff", name: "P3 Leave HR" });
  userIds.push(hrUser.id);
  hrAgent = request.agent(app);
  expect((await login(hrAgent, hrEmail, "Test#12345")).status).toBe(302);

  const managerEmail = uniqueEmail("p3.leave.manager");
  managerUser = await createTestUser({
    email: managerEmail,
    roleSlug: "administrator",
    name: "P3 Leave Manager",
  });
  userIds.push(managerUser.id);
  managerAgent = request.agent(app);
  expect((await login(managerAgent, managerEmail, "Test#12345")).status).toBe(302);
});

afterAll(async () => {
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("the five seeded leave types exist and assume no annual entitlement", async () => {
  const types = await listLeaveTypes();
  const codes = types.map((type) => type.code);

  for (const code of ["vacation", "sick", "emergency", "unpaid", "other"]) {
    expect(codes).toContain(code);
  }
  const vacation = types.find((type) => type.code === "vacation");
  expect(vacation.annualAllowanceDays).toBeNull();
  expect(vacation.requiresApproval).toBe(true);
});

test("HR staff configures a leave type through the UI", async () => {
  typeCode = `p3allow${uniqueSuffix()}`;
  const { token } = await csrfFrom(hrAgent, "/hr/leave/types");

  const response = await hrAgent
    .post("/hr/leave/types")
    .type("form")
    .send({
      _csrf: token,
      code: typeCode,
      name: "P3 allowance leave",
      annualAllowanceDays: "10",
      maxDaysPerRequest: "5",
      requiresApproval: "1",
      isPaid: "0",
      isActive: "1",
      description: "Created by the P3 test suite",
    });

  expect(response.status).toBe(302);
  const type = await LeaveType.findOne({ where: { code: typeCode } });
  expect(type).not.toBeNull();
  expect(Number(type.annualAllowanceDays)).toBe(10);
  expect(Number(type.maxDaysPerRequest)).toBe(5);

  const audit = await AuditLog.findOne({
    where: { module: "hr", action: "leave_type.create", entityId: type.id },
  });
  expect(audit).not.toBeNull();
});

test("an employee files leave and the request stores inclusive days", async () => {
  const employee = track(await makeEmployee({ label: "leave" }));
  const { user, email, password } = await makeEmployeeUser({ employee, roleSlug: "cashier" });
  userIds.push(user.id);

  const agent = request.agent(app);
  await login(agent, email, password);
  const { token } = await csrfFrom(agent, "/hr/leave/new");

  const response = await agent
    .post("/hr/leave")
    .type("form")
    .send({
      _csrf: token,
      leaveType: "vacation",
      startDate: "2027-07-05",
      endDate: "2027-07-07",
      reason: "Family trip",
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toMatch(/^\/hr\/leave\/\d+$/);

  const id = Number(response.headers.location.split("/").pop());
  const record = await LeaveRequest.findByPk(id);
  expect(record.employeeId).toBe(employee.id);
  expect(record.status).toBe("pending");
  expect(Number(record.daysCount)).toBe(3);
  expect(record.reviewedBy).toBeNull();

  const detail = await agent.get(`/hr/leave/${id}`);
  expect(detail.status).toBe(200);
  expect(detail.text).toContain("Family trip");
});

test("an overlapping leave request is refused", async () => {
  const employee = track(await makeEmployee({ label: "overlap" }));
  const first = await requestLeave({
    employeeId: employee.id,
    input: {
      leaveType: "sick",
      startDate: "2027-08-02",
      endDate: "2027-08-04",
      reason: "Flu",
    },
    actorId: hrUser.id,
  });

  await expect(
    requestLeave({
      employeeId: employee.id,
      input: {
        leaveType: "vacation",
        startDate: "2027-08-04",
        endDate: "2027-08-06",
      },
      actorId: hrUser.id,
    })
  ).rejects.toMatchObject({ status: 409, code: "HR_LEAVE_OVERLAP" });

  expect(await LeaveRequest.count({ where: { employeeId: employee.id } })).toBe(1);
  expect(first.status).toBe("pending");
});

test("a reversed date range is rejected before anything is written", async () => {
  const employee = track(await makeEmployee({ label: "baddate" }));

  await expect(
    requestLeave({
      employeeId: employee.id,
      input: {
        leaveType: "vacation",
        startDate: "2027-09-10",
        endDate: "2027-09-08",
      },
    })
  ).rejects.toMatchObject({ status: 422 });

  expect(await LeaveRequest.count({ where: { employeeId: employee.id } })).toBe(0);
});

test("a manager approves a request and the decision is audited", async () => {
  const employee = track(await makeEmployee({ label: "approve" }));
  const record = await requestLeave({
    employeeId: employee.id,
    input: {
      leaveType: "vacation",
      startDate: "2027-10-04",
      endDate: "2027-10-05",
      reason: "Rest",
    },
  });

  const { token } = await csrfFrom(managerAgent, `/hr/leave/${record.id}`);
  const response = await managerAgent
    .post(`/hr/leave/${record.id}/decision`)
    .type("form")
    .send({ _csrf: token, decision: "approve", notes: "Approved by manager" });

  expect(response.status).toBe(302);

  await record.reload();
  expect(record.status).toBe("approved");
  expect(record.reviewedBy).toBe(managerUser.id);
  expect(record.reviewedAt).not.toBeNull();
  expect(record.reviewNotes).toBe("Approved by manager");

  const audit = await AuditLog.findOne({
    where: { module: "hr", action: "leave.approve", entityId: record.id },
  });
  expect(audit).not.toBeNull();
  expect(audit.userId).toBe(managerUser.id);

  await expect(
    decideLeave({
      id: record.id,
      decision: "approve",
      actorUser: managerUser,
    })
  ).rejects.toMatchObject({ status: 409, code: "HR_LEAVE_INVALID_TRANSITION" });
});

test("nobody may approve their own leave request", async () => {
  const employee = track(await makeEmployee({ label: "selfapprove" }));
  await hrUser.update({ employeeId: employee.id });

  const record = await requestLeave({
    employeeId: employee.id,
    input: {
      leaveType: "emergency",
      startDate: "2027-11-02",
      endDate: "2027-11-02",
    },
  });

  await expect(
    decideLeave({
      id: record.id,
      decision: "approve",
      actorUser: await User.findByPk(hrUser.id),
    })
  ).rejects.toMatchObject({ status: 403, code: "HR_LEAVE_SELF_REVIEW" });

  await record.reload();
  expect(record.status).toBe("pending");

  await hrUser.update({ employeeId: null });
});

test("a manager rejects a request with review notes", async () => {
  const employee = track(await makeEmployee({ label: "reject" }));
  const record = await requestLeave({
    employeeId: employee.id,
    input: {
      leaveType: "vacation",
      startDate: "2027-12-06",
      endDate: "2027-12-07",
    },
  });

  const rejected = await decideLeave({
    id: record.id,
    decision: "reject",
    notes: "Peak season coverage",
    actorUser: managerUser,
  });

  expect(rejected.status).toBe("rejected");
  expect(rejected.reviewNotes).toBe("Peak season coverage");

  const audit = await AuditLog.findOne({
    where: { module: "hr", action: "leave.reject", entityId: record.id },
  });
  expect(audit).not.toBeNull();
});

test("a configured allowance blocks a request that would exceed it", async () => {
  const employee = track(await makeEmployee({ label: "balance" }));

  // The type allows 10 days a year and at most 5 per request.
  const first = await requestLeave({
    employeeId: employee.id,
    input: {
      leaveType: typeCode,
      startDate: "2027-03-01",
      endDate: "2027-03-05",
    },
  });
  await decideLeave({ id: first.id, decision: "approve", actorUser: managerUser });

  const second = await requestLeave({
    employeeId: employee.id,
    input: {
      leaveType: typeCode,
      startDate: "2027-03-10",
      endDate: "2027-03-12",
    },
  });
  await decideLeave({ id: second.id, decision: "approve", actorUser: managerUser });

  const balances = await leaveBalances(employee.id, 2027);
  const entry = balances.find((row) => row.code === typeCode);
  expect(entry.allowance).toBe(10);
  expect(entry.approvedDays).toBe(8);
  expect(entry.remaining).toBe(2);

  await expect(
    requestLeave({
      employeeId: employee.id,
      input: {
        leaveType: typeCode,
        startDate: "2027-03-20",
        endDate: "2027-03-24",
      },
    })
  ).rejects.toMatchObject({ status: 409, code: "HR_LEAVE_BALANCE_EXCEEDED" });

  const stored = await LeaveRequest.findAll({ where: { employeeId: employee.id } });
  expect(stored).toHaveLength(2);
});

test("the per-request maximum is enforced from the leave type", async () => {
  const employee = track(await makeEmployee({ label: "maxdays" }));

  await expect(
    requestLeave({
      employeeId: employee.id,
      input: {
        leaveType: typeCode,
        startDate: "2027-04-01",
        endDate: "2027-04-08",
      },
    })
  ).rejects.toMatchObject({ status: 422 });
});

test("a pending request can be cancelled by its owner, once", async () => {
  const employee = track(await makeEmployee({ label: "cancel" }));
  const { user, email, password } = await makeEmployeeUser({ employee, roleSlug: "cashier" });
  userIds.push(user.id);

  const record = await requestLeave({
    employeeId: employee.id,
    input: {
      leaveType: "other",
      startDate: "2027-05-04",
      endDate: "2027-05-04",
    },
  });

  const agent = request.agent(app);
  await login(agent, email, password);
  const { token } = await csrfFrom(agent, `/hr/leave/${record.id}`);

  const response = await agent
    .post(`/hr/leave/${record.id}/cancel`)
    .type("form")
    .send({ _csrf: token, reason: "Plans changed" });
  expect(response.status).toBe(302);

  await record.reload();
  expect(record.status).toBe("cancelled");

  await expect(
    cancelLeave({ id: record.id, actorUser: user })
  ).rejects.toMatchObject({ status: 409, code: "HR_LEAVE_INVALID_TRANSITION" });
});

test("one employee cannot read another employee's leave request", async () => {
  const owner = track(await makeEmployee({ label: "owner" }));
  const stranger = track(await makeEmployee({ label: "stranger" }));
  const { user, email, password } = await makeEmployeeUser({ employee: stranger, roleSlug: "cashier" });
  userIds.push(user.id);

  const record = await requestLeave({
    employeeId: owner.id,
    input: {
      leaveType: "sick",
      startDate: "2027-06-01",
      endDate: "2027-06-02",
    },
  });

  const agent = request.agent(app);
  await login(agent, email, password);

  const response = await agent.get(`/hr/leave/${record.id}`);
  expect(response.status).toBe(403);
  expect(response.text).toContain("only view your own leave requests");
});

test("the leave request form is available to an employee without hr permission", async () => {
  const email = uniqueEmail("p3.leave.form");
  const user = await createTestUser({ email, roleSlug: "cashier" });
  userIds.push(user.id);
  const agent = request.agent(app);
  await login(agent, email, "Test#12345");

  const response = await agent.get("/hr/leave/new");
  expect(response.status).toBe(200);
  expect(response.text).toContain("File leave");
  expect(response.text).toContain("not linked to an employee record");
});
