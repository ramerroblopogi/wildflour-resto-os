import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import { sequelize, Employee, User, AuditLog, EmployeeStatusHistory } from "../models/index.js";
import { createTestUser, csrfFrom, login, uniqueEmail } from "./helpers.js";
import {
  cleanupFixtures,
  ensureDepartment,
  ensurePosition,
  makeEmployee,
  makeEmployeeUser,
  uniqueSuffix,
} from "./p3-helpers.js";
import { createEmployee } from "../services/employeeService.js";
import { localDate } from "../services/hrTime.js";

let adminAgent;
let adminUser;
let department;
let position;
const employeeIds = [];
const userIds = [];

function track(employee) {
  employeeIds.push(employee.id);
  return employee;
}

beforeAll(async () => {
  adminAgent = request.agent(app);
  const signIn = await login(adminAgent, config.admin.email, config.admin.password);
  expect(signIn.status).toBe(302);
  adminUser = await User.findOne({ where: { email: config.admin.email } });

  department = await ensureDepartment(`P3 People ${uniqueSuffix()}`);
  position = await ensurePosition(department.id, "Line cook");
});

afterAll(async () => {
  await cleanupFixtures({
    employeeIds,
    userIds,
    departmentIds: [department.id],
  });
  await sequelize.close();
});

test("an administrator creates an employee and the action is audited", async () => {
  const { token } = await csrfFrom(adminAgent, "/hr/employees/new");
  const email = uniqueEmail("p3.created");

  const response = await adminAgent
    .post("/hr/employees")
    .type("form")
    .send({
      _csrf: token,
      firstName: "Maria",
      lastName: "Santos",
      email,
      departmentId: department.id,
      positionId: position.id,
      hireDate: "2027-02-01",
      status: "active",
      payType: "hourly",
      phone: "0917 000 0001",
      emergencyContact: "Ana Santos 0917 000 0002",
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toMatch(/^\/hr\/employees\/\d+$/);

  const id = Number(response.headers.location.split("/").pop());
  const created = await Employee.findByPk(id);
  employeeIds.push(id);

  expect(created).not.toBeNull();
  expect(created.firstName).toBe("Maria");
  expect(created.lastName).toBe("Santos");
  expect(created.employeeNo).toMatch(/^WFC-\d{4,}$/);
  expect(created.departmentId).toBe(department.id);
  expect(created.positionId).toBe(position.id);

  const audit = await AuditLog.findOne({
    where: { module: "hr", action: "employee.create", entityId: id },
  });
  expect(audit).not.toBeNull();
  expect(audit.userId).toBe(adminUser.id);
});

test("employee creation rejects a missing first name without writing a row", async () => {
  const before = await Employee.count();
  const { token } = await csrfFrom(adminAgent, "/hr/employees/new");

  const response = await adminAgent
    .post("/hr/employees")
    .type("form")
    .send({ _csrf: token, firstName: "", lastName: "NoFirst" });

  expect(response.status).toBe(422);
  expect(response.text).toContain("First name is required.");
  expect(await Employee.count()).toBe(before);
});

test("a duplicate employee ID is rejected with a field error", async () => {
  const employeeNo = `DUPT${uniqueSuffix()}`;
  const first = await createEmployee({
    input: { employeeNo, firstName: "Dup", lastName: "First" },
    actorId: adminUser.id,
  });
  track(first);

  const { token } = await csrfFrom(adminAgent, "/hr/employees/new");
  const response = await adminAgent
    .post("/hr/employees")
    .type("form")
    .send({ _csrf: token, employeeNo, firstName: "Dup", lastName: "Second" });

  expect(response.status).toBe(422);
  expect(response.text).toContain("already in use");
  expect(await Employee.count({ where: { employeeNo } })).toBe(1);
});

test("updating an employee records a status history row when the status changes", async () => {
  const employee = track(await makeEmployee({ label: "update", departmentId: department.id }));

  const { token } = await csrfFrom(adminAgent, `/hr/employees/${employee.id}/edit`);
  const response = await adminAgent
    .post(`/hr/employees/${employee.id}`)
    .type("form")
    .send({
      _csrf: token,
      firstName: employee.firstName,
      lastName: "Renamed",
      departmentId: department.id,
      hireDate: "2027-01-04",
      status: "on_leave",
      payType: "hourly",
      statusReason: "Approved study leave",
    });

  expect(response.status).toBe(302);
  await employee.reload();
  expect(employee.lastName).toBe("Renamed");
  expect(employee.status).toBe("on_leave");

  const history = await EmployeeStatusHistory.findAll({ where: { employeeId: employee.id } });
  expect(history).toHaveLength(1);
  expect(history[0].fromStatus).toBe("active");
  expect(history[0].toStatus).toBe("on_leave");
  expect(history[0].changedBy).toBe(adminUser.id);
});

test("deactivation sets the separation fields and cannot run twice", async () => {
  const employee = track(await makeEmployee({ label: "deactivate" }));
  const { token } = await csrfFrom(adminAgent, `/hr/employees/${employee.id}`);

  const response = await adminAgent
    .post(`/hr/employees/${employee.id}/deactivate`)
    .type("form")
    .send({ _csrf: token, reason: "Resigned", effectiveDate: "2027-03-01" });

  expect(response.status).toBe(302);
  await employee.reload();
  expect(employee.status).toBe("inactive");
  expect(String(employee.separationDate)).toBe("2027-03-01");
  expect(employee.separationReason).toBe("Resigned");

  const historyAfterFirst = await EmployeeStatusHistory.count({
    where: { employeeId: employee.id },
  });
  expect(historyAfterFirst).toBe(1);

  const second = await adminAgent
    .post(`/hr/employees/${employee.id}/deactivate`)
    .type("form")
    .send({ _csrf: token, reason: "Again" });

  expect(second.status).toBe(302);
  await employee.reload();
  expect(employee.status).toBe("inactive");
  expect(
    await EmployeeStatusHistory.count({ where: { employeeId: employee.id } })
  ).toBe(historyAfterFirst);
});

test("one account may link to one employee only", async () => {
  const employee = track(await makeEmployee({ label: "link" }));
  const email = uniqueEmail("p3.linked");
  const user = await createTestUser({ email, roleSlug: "cashier" });
  userIds.push(user.id);

  await user.update({ employeeId: employee.id });
  await user.reload();
  expect(user.employeeId).toBe(employee.id);

  const secondEmail = uniqueEmail("p3.linked.second");
  const second = await createTestUser({ email: secondEmail, roleSlug: "cashier" });
  userIds.push(second.id);

  await expect(second.update({ employeeId: employee.id })).rejects.toThrow();
  await second.reload();
  expect(second.employeeId).toBeNull();
});

test("directory search, status filter and pagination run against the database", async () => {
  const suffix = uniqueSuffix();
  const match = track(
    await makeEmployee({ label: "search", extra: { lastName: `Zephyr${suffix}` } })
  );
  const other = track(
    await makeEmployee({ label: "search", extra: { lastName: `Quartz${suffix}` } })
  );
  const inactive = track(
    await makeEmployee({
      label: "search",
      status: "inactive",
      extra: { lastName: `ZephyrInactive${suffix}` },
    })
  );

  const search = await adminAgent.get(`/hr/employees?q=Zephyr${suffix}`);
  expect(search.status).toBe(200);
  expect(search.text).toContain(`Zephyr${suffix}`);
  expect(search.text).not.toContain(`Quartz${suffix}`);

  const filtered = await adminAgent.get(`/hr/employees?q=ZephyrInactive${suffix}&status=inactive`);
  expect(filtered.status).toBe(200);
  expect(filtered.text).toContain(`ZephyrInactive${suffix}`);

  const pageTwo = await adminAgent.get("/hr/employees?page=2");
  expect(pageTwo.status).toBe(200);

  const beyond = await adminAgent.get("/hr/employees?page=999");
  expect(beyond.status).toBe(200);
  expect(beyond.text).toContain("No employees match this view");

  expect(match.id).not.toBe(other.id);
  expect(inactive.status).toBe("inactive");
});

test("an employee account sees only its own HR page, never the directory", async () => {
  const employee = track(await makeEmployee({ label: "self" }));
  const otherEmployee = track(await makeEmployee({ label: "other" }));
  const { user, email, password } = await makeEmployeeUser({ employee, roleSlug: "host" });
  userIds.push(user.id);

  const agent = request.agent(app);
  const signIn = await login(agent, email, password);
  expect(signIn.status).toBe(302);

  const mine = await agent.get("/hr/me");
  expect(mine.status).toBe(200);
  expect(mine.text).toContain(employee.employeeNo);

  const directory = await agent.get("/hr/employees");
  expect(directory.status).toBe(403);

  const dashboard = await agent.get("/hr");
  expect(dashboard.status).toBe(403);

  const otherProfile = await agent.get(`/hr/employees/${otherEmployee.id}`);
  expect(otherProfile.status).toBe(403);
});

test("the employee profile withholds contact data from the directory listing", async () => {
  const phone = `0999${uniqueSuffix().slice(-6)}`;
  const employee = track(await makeEmployee({ label: "privacy", phone }));
  const { user, email, password } = await makeEmployeeUser({ employee, roleSlug: "hr_staff" });
  userIds.push(user.id);

  const agent = request.agent(app);
  await login(agent, email, password);

  const profile = await agent.get(`/hr/employees/${employee.id}`);
  expect(profile.status).toBe(200);
  expect(profile.text).toContain(phone);

  const directory = await agent.get(`/hr/employees?q=${employee.employeeNo}`);
  expect(directory.status).toBe(200);
  expect(directory.text).toContain(employee.employeeNo);
  expect(directory.text).not.toContain(phone);
});

test("deactivation date defaults to the current business date", async () => {
  const employee = track(await makeEmployee({ label: "default" }));
  const { token } = await csrfFrom(adminAgent, `/hr/employees/${employee.id}`);

  await adminAgent
    .post(`/hr/employees/${employee.id}/deactivate`)
    .type("form")
    .send({ _csrf: token });

  await employee.reload();
  expect(String(employee.separationDate)).toBe(localDate());
});
