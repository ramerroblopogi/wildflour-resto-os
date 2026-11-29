import request from "supertest";
import app from "../index.js";
import {
  sequelize,
  Role,
  RolePermission,
  Employee,
} from "../models/index.js";
import { createTestUser, login, csrfFrom, uniqueEmail } from "./helpers.js";
import { cleanupFixtures, makeEmployee, makeEmployeeUser } from "./p3-helpers.js";

const ROLE_SLUGS = [
  "administrator",
  "host",
  "cashier",
  "inventory_staff",
  "hr_staff",
];

const agents = {};
const users = {};
const employeeIds = [];
const userIds = [];

beforeAll(async () => {
  for (const slug of ROLE_SLUGS) {
    const email = uniqueEmail(`p3.rbac.${slug}`);
    users[slug] = await createTestUser({
      email,
      roleSlug: slug,
      name: `P3 ${slug}`,
    });
    userIds.push(users[slug].id);

    const agent = request.agent(app);
    const signIn = await login(agent, email, "Test#12345");
    expect(signIn.status).toBe(302);
    agents[slug] = agent;
  }
});

afterAll(async () => {
  await cleanupFixtures({ employeeIds, userIds });
  await sequelize.close();
});

test("only Admin and HR Staff may open the HR module", async () => {
  const expected = {
    administrator: 200,
    hr_staff: 200,
    host: 403,
    cashier: 403,
    inventory_staff: 403,
  };

  for (const slug of ROLE_SLUGS) {
    const response = await agents[slug].get("/hr");
    expect({ role: slug, status: response.status }).toEqual({
      role: slug,
      status: expected[slug],
    });
  }
});

test("employee creation is limited to roles with hr.create", async () => {
  const expected = {
    administrator: 200,
    hr_staff: 200,
    host: 403,
    cashier: 403,
    inventory_staff: 403,
  };

  for (const slug of ROLE_SLUGS) {
    const response = await agents[slug].get("/hr/employees/new");
    expect({ role: slug, status: response.status }).toEqual({
      role: slug,
      status: expected[slug],
    });
  }
});

test("deactivation needs hr.delete and is refused outside the HR module", async () => {
  const employee = await makeEmployee({ label: "rbacdel" });
  employeeIds.push(employee.id);

  // A reservation account cannot even read the employee record.
  const denied = await agents.host.get(`/hr/employees/${employee.id}`);
  expect(denied.status).toBe(403);
  expect(denied.text).toContain("Access denied");

  const hostToken = await csrfFrom(agents.host, "/dashboard");
  const blocked = await agents.host
    .post(`/hr/employees/${employee.id}/deactivate`)
    .type("form")
    .send({ _csrf: hostToken.token, reason: "Not allowed" });
  expect(blocked.status).toBe(403);

  await employee.reload();
  expect(employee.status).toBe("active");

  const hrToken = await csrfFrom(agents.hr_staff, `/hr/employees/${employee.id}`);
  const allowed = await agents.hr_staff
    .post(`/hr/employees/${employee.id}/deactivate`)
    .type("form")
    .send({ _csrf: hrToken.token, reason: "Resigned" });
  expect(allowed.status).toBe(302);

  await employee.reload();
  expect(employee.status).toBe("inactive");
});

test("anonymous visitors are redirected to the sign-in page", async () => {
  const hr = await request(app).get("/hr");
  expect(hr.status).toBe(302);
  expect(hr.headers.location).toBe("/login");

  const me = await request(app).get("/hr/me");
  expect(me.status).toBe(302);
  expect(me.headers.location).toBe("/login");

  // CSRF runs before authentication, so an anonymous POST without a token is
  // refused rather than redirected.
  const clock = await request(app).post("/hr/attendance/clock-in").type("form").send({});
  expect(clock.status).toBe(403);
});

test("a POST without a CSRF token is refused before any write", async () => {
  const before = await Employee.count();

  const response = await agents.administrator
    .post("/hr/employees")
    .type("form")
    .send({ firstName: "NoToken", lastName: "AtAll" });

  expect(response.status).toBe(403);
  expect(await Employee.count()).toBe(before);
});

test("the six-role HR permission matrix is enforced server-side", async () => {
  const roles = await Role.findAll();
  expect(roles).toHaveLength(6);

  // Only roles that list the `hr` module have a row. A missing row means the
  // role is denied, which is how host, cashier and inventory staff are scoped.
  const hrRows = await RolePermission.findAll({ where: { module: "hr" } });
  expect(hrRows).toHaveLength(2);

  const bySlug = new Map(roles.map((role) => [role.id, role.slug]));
  const flags = Object.fromEntries(
    hrRows.map((row) => [
      bySlug.get(row.roleId),
      {
        view: row.canView,
        create: row.canCreate,
        update: row.canUpdate,
        delete: row.canDelete,
      },
    ])
  );

  expect(flags.administrator).toEqual({ view: true, create: true, update: true, delete: true });
  expect(flags.hr_staff).toEqual({ view: true, create: true, update: true, delete: true });
  expect(flags.host).toBeUndefined();
  expect(flags.cashier).toBeUndefined();
  expect(flags.inventory_staff).toBeUndefined();
  // Kitchen Staff never receives an HR row at all.
  expect(flags.kitchen_staff).toBeUndefined();

  const allPermissions = await RolePermission.count();
  expect(allPermissions).toBe(28);
});

test("a cashier with a linked employee record gets self-service only", async () => {
  const employee = await makeEmployee({ label: "rbacself" });
  employeeIds.push(employee.id);

  // Link the cashier account that is already signed in via `agents.cashier`.
  await users.cashier.update({ employeeId: employee.id });

  const self = await agents.cashier.get("/hr/me");
  expect(self.status).toBe(200);
  expect(self.text).toContain(employee.employeeNo);
  expect(self.text).toContain("Clock in");

  const myAttendance = await agents.cashier.get("/hr/me/attendance");
  expect(myAttendance.status).toBe(200);
  expect(myAttendance.text).toContain("My attendance");

  const mySchedule = await agents.cashier.get("/hr/me/schedule");
  expect(mySchedule.status).toBe(200);
  expect(mySchedule.text).toContain("My schedule");

  const directory = await agents.cashier.get("/hr/employees");
  expect(directory.status).toBe(403);

  const attendance = await agents.cashier.get("/hr/attendance");
  expect(attendance.status).toBe(403);
});

test("an account without an employee link is refused self-service", async () => {
  const response = await agents.host.get("/hr/me");
  expect(response.status).toBe(403);
  expect(response.text).toContain("not linked to an employee record");
});

test("every HR page renders for HR staff without a server error", async () => {
  const employee = await makeEmployee({ label: "rbacpages" });
  employeeIds.push(employee.id);

  const pages = [
    "/hr",
    "/hr/employees",
    "/hr/employees/new",
    `/hr/employees/${employee.id}`,
    `/hr/employees/${employee.id}/edit`,
    "/hr/attendance",
    "/hr/shifts",
    "/hr/shifts/schedule",
    "/hr/shifts/new",
    "/hr/leave",
    "/hr/leave/new",
    "/hr/leave/types",
  ];

  for (const path of pages) {
    const response = await agents.hr_staff.get(path);
    expect({ path, status: response.status }).toEqual({ path, status: 200 });
  }
});
