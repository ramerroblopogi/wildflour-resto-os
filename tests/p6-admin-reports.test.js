import bcrypt from "bcrypt";
import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import {
  sequelize,
  User,
  Role,
  RolePermission,
  AuditLog,
} from "../models/index.js";
import { createTestUser, login, csrfFrom, uniqueEmail } from "./helpers.js";

const createdUserIds = [];
const agents = {};
let adminAgent;
let adminUser;

async function signIn(email, password = "Test#12345") {
  const agent = request.agent(app);
  const response = await login(agent, email, password);
  expect(response.status).toBe(302);
  return agent;
}

beforeAll(async () => {
  adminAgent = request.agent(app);
  expect((await login(adminAgent, config.admin.email, config.admin.password)).status).toBe(302);
  adminUser = await User.findOne({ where: { email: config.admin.email } });

  for (const slug of ["host", "cashier", "inventory_staff", "hr_staff"]) {
    const email = uniqueEmail(`p6.${slug}`);
    const user = await createTestUser({ email, roleSlug: slug, name: `P6 ${slug}` });
    createdUserIds.push(user.id);
    agents[slug] = await signIn(email);
  }
});

afterAll(async () => {
  if (createdUserIds.length) {
    await AuditLog.destroy({ where: { userId: createdUserIds } });
    await User.destroy({ where: { id: createdUserIds } });
  }
  await sequelize.close();
});

test("exactly six active roles exist and manager is retired", async () => {
  const roles = await Role.findAll({ order: [["id", "ASC"]] });
  expect(roles).toHaveLength(6);
  expect(roles.map((role) => role.slug).sort()).toEqual(
    ["administrator", "cashier", "host", "hr_staff", "inventory_staff", "kitchen_staff"].sort()
  );
  expect(roles.map((role) => role.name).sort()).toEqual(
    ["Admin", "HR Staff", "Inventory Staff", "Kitchen Staff", "POS Staff", "Reservation Staff"].sort()
  );
  expect(roles.find((role) => role.slug === "manager")).toBeUndefined();

  const adminRole = roles.find((role) => role.slug === "administrator");
  const adminPermissions = await RolePermission.findAll({
    where: { roleId: adminRole.id },
  });
  expect(adminPermissions).toHaveLength(9);
  expect(adminPermissions.every((row) => row.canView && row.canCreate && row.canUpdate && row.canDelete)).toBe(true);
});

test("Admin pages open for Admin and are refused to operational roles", async () => {
  for (const path of ["/admin/users", "/admin/roles", "/admin/audit", "/admin/system"]) {
    const response = await adminAgent.get(path);
    expect({ path, status: response.status }).toEqual({ path, status: 200 });
  }

  expect((await agents.host.get("/admin/users")).status).toBe(403);
  expect((await agents.cashier.get("/admin/roles")).status).toBe(403);
  expect((await agents.hr_staff.get("/admin/audit")).status).toBe(403);
});

test("Admin creates an individual account with a hashed password that can sign in", async () => {
  const email = uniqueEmail("p6.created");
  const role = await Role.findOne({ where: { slug: "inventory_staff" } });
  const { token } = await csrfFrom(adminAgent, "/admin/users/new");

  const response = await adminAgent
    .post("/admin/users")
    .type("form")
    .send({
      _csrf: token,
      name: "P6 Created Staff",
      email,
      roleId: role.id,
      employeeId: "",
      password: "TempPass1234",
      confirm_password: "TempPass1234",
      isActive: "1",
    });
  expect(response.status).toBe(302);

  const user = await User.findOne({ where: { email } });
  expect(user).toBeTruthy();
  createdUserIds.push(user.id);
  expect(user.password).not.toContain("TempPass1234");
  expect(await bcrypt.compare("TempPass1234", user.password)).toBe(true);

  const agent = await signIn(email, "TempPass1234");
  expect((await agent.get("/inventory")).status).toBe(200);

  const audit = await AuditLog.findOne({
    where: { action: "admin.user.create", entityId: user.id },
  });
  expect(audit).toBeTruthy();
});

test("a weak or mismatched password is rejected before any account is written", async () => {
  const email = uniqueEmail("p6.weak");
  const role = await Role.findOne({ where: { slug: "host" } });
  const { token } = await csrfFrom(adminAgent, "/admin/users/new");

  const weak = await adminAgent
    .post("/admin/users")
    .type("form")
    .send({
      _csrf: token,
      name: "Weak Password",
      email,
      roleId: role.id,
      password: "short",
      confirm_password: "short",
    });
  expect(weak.status).toBe(400);
  expect(await User.findOne({ where: { email } })).toBeNull();

  const mismatch = await adminAgent
    .post("/admin/users")
    .type("form")
    .send({
      _csrf: token,
      name: "Mismatch Password",
      email,
      roleId: role.id,
      password: "TempPass1234",
      confirm_password: "TempPass9999",
    });
  expect(mismatch.status).toBe(400);
  expect(await User.findOne({ where: { email } })).toBeNull();
});

test("Admin cannot deactivate their own account", async () => {
  const { token } = await csrfFrom(adminAgent, "/admin/users");
  const response = await adminAgent
    .post(`/admin/users/${adminUser.id}/toggle`)
    .type("form")
    .send({ _csrf: token });
  expect(response.status).toBe(302);

  await adminUser.reload();
  expect(adminUser.isActive).toBe(true);
});

test("Admin edits role permissions and the change is enforced immediately", async () => {
  const { token } = await csrfFrom(adminAgent, "/admin/roles");
  const before = await agents.host.get("/reservations/new");
  expect(before.status).toBe(200);

  const removeCreate = await adminAgent
    .post("/admin/roles/host/permissions")
    .type("form")
    .send({
      _csrf: token,
      dashboard_view: "1",
      pos_view: "1",
      reports_view: "1",
      reservations_view: "1",
      reservations_update: "1",
      reservations_delete: "1",
      // reservations_create intentionally omitted
    });
  expect(removeCreate.status).toBe(302);

  const denied = await agents.host.get("/reservations/new");
  expect(denied.status).toBe(403);

  const restore = await adminAgent
    .post("/admin/roles/host/permissions")
    .type("form")
    .send({
      _csrf: token,
      dashboard_view: "1",
      pos_view: "1",
      reports_view: "1",
      reservations_view: "1",
      reservations_create: "1",
      reservations_update: "1",
      reservations_delete: "1",
    });
  expect(restore.status).toBe(302);
  expect((await agents.host.get("/reservations/new")).status).toBe(200);
});

test("Admin permissions themselves cannot be reduced through the role form", async () => {
  const adminRole = await Role.findOne({ where: { slug: "administrator" } });
  const before = await RolePermission.count({ where: { roleId: adminRole.id } });
  const { token } = await csrfFrom(adminAgent, "/admin/roles");

  const response = await adminAgent
    .post("/admin/roles/administrator/permissions")
    .type("form")
    .send({ _csrf: token, dashboard_view: "1" });
  expect(response.status).toBe(302);
  expect(await RolePermission.count({ where: { roleId: adminRole.id } })).toBe(before);
});

test("reports show only the sections each role is authorised to see", async () => {
  const cashier = await agents.cashier.get("/reports");
  expect(cashier.status).toBe(200);
  expect(cashier.text).toContain("Net sales");

  const inventory = await agents.inventory_staff.get("/reports");
  expect(inventory.status).toBe(200);
  expect(inventory.text).toContain("Stock value");
  expect(inventory.text).not.toContain("Net sales");

  const hr = await agents.hr_staff.get("/reports");
  expect(hr.status).toBe(200);
  expect(hr.text).toContain("HR &amp; attendance");
  expect(hr.text).not.toContain("Net sales");

  const host = await agents.host.get("/reports");
  expect(host.status).toBe(200);
  expect(host.text).toContain("Reservations &amp; tables");
  expect(host.text).not.toContain("Net sales");

  const admin = await adminAgent.get("/reports");
  expect(admin.status).toBe(200);
  expect(admin.text).toContain("Net sales");
  expect(admin.text).toContain("Audit activity");
});

test("CSV exports respect both the reports module and the underlying module", async () => {
  const from = "2026-01-01";
  const to = "2026-12-31";

  const sales = await adminAgent.get(`/reports/export.csv?type=sales&from=${from}&to=${to}`);
  expect(sales.status).toBe(200);
  expect(sales.headers["content-type"]).toContain("text/csv");
  expect(sales.text).toContain("Order,Completed at,Type,Total");

  const denied = await agents.inventory_staff.get(
    `/reports/export.csv?type=sales&from=${from}&to=${to}`
  );
  expect(denied.status).toBe(403);

  const stock = await agents.inventory_staff.get(
    `/reports/export.csv?type=inventory&from=${from}&to=${to}`
  );
  expect(stock.status).toBe(200);
  expect(stock.text).toContain("SKU,Item,Unit");
});

test("the audit page renders recorded account activity", async () => {
  const response = await adminAgent.get("/admin/audit?q=admin.user.create");
  expect(response.status).toBe(200);
  expect(response.text).toContain("admin.user.create");
  expect(response.text).toContain("Created account");
});
