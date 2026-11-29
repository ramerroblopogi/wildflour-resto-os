import { sequelize, Role, RolePermission } from "../models/index.js";
import { migrateUp, migrationStatus } from "../database/runner.js";
import { seedDatabase } from "../database/seed.js";

afterAll(async () => {
  await sequelize.close();
});

test("P1 schema objects exist on top of the live baseline", async () => {
  const queryInterface = sequelize.getQueryInterface();
  const tables = (await queryInterface.showAllTables()).map((table) =>
    String(typeof table === "string" ? table : table.table_name).toLowerCase()
  );

  expect(tables).toEqual(
    expect.arrayContaining([
      "roles",
      "role_permissions",
      "users",
      "employees",
      "sessions",
      "schema_migrations",
    ])
  );

  const userColumns = await queryInterface.describeTable("users");
  expect(userColumns).toHaveProperty("failed_login_count");
  expect(userColumns).toHaveProperty("locked_until");
  expect(userColumns).toHaveProperty("password_changed_at");

  const sessionColumns = await queryInterface.describeTable("sessions");
  expect(sessionColumns).toHaveProperty("sid");
  expect(sessionColumns).toHaveProperty("expires");
  expect(sessionColumns).toHaveProperty("data");
});

test("migration runner is idempotent", async () => {
  const before = await migrationStatus();
  expect(before.applied.length).toBeGreaterThanOrEqual(2);
  expect(before.pending).toHaveLength(0);

  const result = await migrateUp();
  expect(result.applied).toHaveLength(0);
  expect(result.skipped).toBe(before.total);
});

test("seeder is idempotent and preserves the role matrix", async () => {
  const rolesBefore = await Role.count();
  const permissionsBefore = await RolePermission.count();

  const first = await seedDatabase();
  expect(first.rolesCreated).toBe(0);
  expect(first.permissionsCreated).toBe(0);
  expect(first.admin.action).toBe("existing");

  const second = await seedDatabase();
  expect(second.rolesCreated).toBe(0);
  expect(second.permissionsCreated).toBe(0);

  expect(await Role.count()).toBe(rolesBefore);
  expect(await RolePermission.count()).toBe(permissionsBefore);
});

test("all six system roles have module permissions", async () => {
  const roles = await Role.findAll({
    include: [{ model: RolePermission, as: "permissions" }],
  });
  expect(roles).toHaveLength(6);

  for (const role of roles) {
    expect(role.permissions.length).toBeGreaterThan(0);
  }

  const administrator = roles.find((role) => role.slug === "administrator");
  const modules = administrator.permissions.map((permission) => permission.module);
  expect(modules).toEqual(
    expect.arrayContaining([
      "admin",
      "dashboard",
      "hr",
      "inventory",
      "pos",
      "reports",
      "reservations",
      "payroll",
      "kitchen",
    ])
  );

  const kitchen = roles.find((role) => role.slug === "kitchen_staff");
  expect(kitchen.permissions.map((permission) => permission.module).sort()).toEqual(
    ["dashboard", "kitchen"]
  );
});
