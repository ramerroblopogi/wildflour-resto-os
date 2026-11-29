import { sequelize, LeaveType, RolePermission, Setting } from "../models/index.js";
import { migrateUp, migrationStatus } from "../database/runner.js";

afterAll(async () => {
  await sequelize.close();
});

async function tableColumns(table) {
  return sequelize.getQueryInterface().describeTable(table);
}

test("re-running the migration runner applies nothing and changes nothing", async () => {
  const before = await migrationStatus();
  const leaveTypesBefore = await LeaveType.count();
  const settingsBefore = await Setting.count();
  const permissionsBefore = await RolePermission.count();

  const result = await migrateUp();

  expect(result.applied).toEqual([]);
  expect(result.skipped).toBe(before.total);

  expect(await LeaveType.count()).toBe(leaveTypesBefore);
  expect(await Setting.count()).toBe(settingsBefore);
  expect(await RolePermission.count()).toBe(permissionsBefore);
});

test("the ledger records every applied migration exactly once", async () => {
  const rows = await sequelize.query(
    "SELECT name, COUNT(*) AS total FROM schema_migrations GROUP BY name ORDER BY name",
    { type: "SELECT" }
  );

  expect(rows.map((row) => row.name)).toEqual([
    "001-baseline.js",
    "002-auth-hardening.js",
    "003-reservations.js",
    "004-hr-management.js",
    "005-pos.js",
    "006-inventory-core.js",
    "007-role-consolidation.js",
    "008-import-provenance.js",
    "009-branches.js",
    "010-menu-item-prices.js",
    "011-opening-stock.js",
    "012-recipe-yield.js",
    "013-import-batches.js",
    "014-attendance-payroll-kitchen.js",
  ]);
  for (const row of rows) {
    expect(Number(row.total)).toBe(1);
  }
});

test("all P3 columns exist on the pre-existing tables", async () => {
  const employees = await tableColumns("employees");
  expect(employees).toHaveProperty("separation_date");
  expect(employees).toHaveProperty("separation_reason");
  expect(employees).toHaveProperty("employee_no");

  const attendance = await tableColumns("attendance");
  expect(attendance).toHaveProperty("shift_id");
  expect(attendance).toHaveProperty("late_minutes");
  expect(attendance).toHaveProperty("undertime_minutes");
  expect(attendance).toHaveProperty("worked_minutes");

  const leaveRequests = await tableColumns("leave_requests");
  expect(leaveRequests).toHaveProperty("days_count");
  expect(leaveRequests).toHaveProperty("reviewed_by");

  const history = await tableColumns("employee_status_history");
  expect(history).toHaveProperty("employee_id");
  expect(history).toHaveProperty("to_status");

  const leaveTypes = await tableColumns("leave_types");
  expect(leaveTypes).toHaveProperty("annual_allowance_days");
  expect(leaveTypes).toHaveProperty("max_days_per_request");
  expect(leaveTypes).toHaveProperty("requires_approval");
});

test("the uniqueness guarantees exist in the live schema", async () => {
  const rows = await sequelize.query(
    "SELECT table_name AS tbl, index_name AS idx, MAX(non_unique) AS uniq, " +
      "GROUP_CONCAT(column_name ORDER BY seq_in_index) AS col_list " +
      "FROM information_schema.statistics WHERE table_schema = DATABASE() " +
      "AND table_name IN ('attendance','users','employees','leave_types') " +
      "AND non_unique = 0 GROUP BY table_name, index_name",
    { type: "SELECT" }
  );

  const has = (table, columns) =>
    rows.some((row) => row.tbl === table && row.col_list === columns);

  expect(has("attendance", "employee_id,work_date")).toBe(true);
  expect(has("users", "employee_id")).toBe(true);
  expect(has("employees", "employee_no")).toBe(true);
  expect(has("leave_types", "code")).toBe(true);
});

test("the seeded leave types keep a NULL allowance so no policy is invented", async () => {
  const seeded = await LeaveType.findAll({
    where: { code: ["vacation", "sick", "emergency", "unpaid", "other"] },
  });

  expect(seeded.length).toBe(5);
  for (const type of seeded) {
    expect(type.annualAllowanceDays).toBeNull();
    expect(type.maxDaysPerRequest).toBeNull();
  }
});

test("HR settings are present with documented defaults", async () => {
  const rows = await Setting.findAll({ where: { group: "hr" } });
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));

  expect(values.hr_timezone).toBe("Asia/Manila");
  expect(values.hr_work_start).toBe("09:00");
  expect(values.hr_work_end).toBe("18:00");
  expect(values.hr_grace_minutes).toBe("5");
  expect(values.hr_week_starts_on).toBe("1");
  expect(values.hr_max_shift_minutes).toBe("720");
});

test("the six-role matrix is owned by the role/feature migrations, not the HR migration", async () => {
  const roles = await sequelize.query("SELECT COUNT(*) AS total FROM roles", {
    type: "SELECT",
  });
  // 007 consolidated the five original roles; 014 adds Kitchen Staff.
  expect(Number(roles[0].total)).toBe(6);

  const permissions = await RolePermission.count();
  expect(permissions).toBe(28);

  const hr = await RolePermission.count({ where: { module: "hr" } });
  expect(hr).toBe(2);
});
