/**
 * 014 — Attendance completion, payroll management, kitchen workflow, sixth role.
 *
 * Additive only. Nothing is dropped, truncated or reset, and no existing row is
 * deleted. Every step checks first, so the migration is safe to re-run.
 *
 * attendance
 *   + break_started_at, break_ended_at, break_minutes
 *   + overtime_minutes
 *   + is_corrected, corrected_by, correction_reason
 *   The `status` enum is NOT altered: "on break" and "not yet timed in" are
 *   derived from timestamps at read time, which needs no destructive DDL.
 *
 * pos_orders / pos_order_items
 *   + kitchen_status / kitchen_priority / kitchen timestamps / cancel reason
 *   Legacy rows are back-filled so the Kitchen Display does not replay history:
 *   paid orders -> completed, voided/refunded -> cancelled. Open orders stay
 *   pending (they are genuinely still in the kitchen).
 *
 * payroll
 *   payroll_periods, payroll_items, payroll_adjustments
 *   Compensation rules (hours per day, working days, overtime multiplier,
 *   late/absence deduction switches) are stored per period in `config`, so no
 *   wage or statutory rate is invented by this migration. Periods with missing
 *   employee rates or incomplete configuration are flagged, not guessed.
 *
 * roles
 *   + kitchen_staff (Kitchen Staff), the sixth role. Existing five roles keep
 *     their slugs, names and assignments. New `payroll` and `kitchen` modules
 *     are granted: Admin = full; HR Staff = payroll full; POS Staff = kitchen
 *     view (status only); Kitchen Staff = kitchen full + dashboard view.
 */

function q(queryInterface) {
  return queryInterface.sequelize;
}

async function tableExists(queryInterface, table) {
  const tables = await queryInterface.showAllTables();
  return tables.some(
    (entry) =>
      (typeof entry === "string" ? entry : entry.table_name)?.toLowerCase() ===
      table.toLowerCase()
  );
}

async function columnExists(queryInterface, table, column) {
  if (!(await tableExists(queryInterface, table))) return false;
  const description = await queryInterface.describeTable(table);
  return Boolean(description[column]);
}

async function indexExists(queryInterface, table, indexName) {
  if (!(await tableExists(queryInterface, table))) return false;
  const rows = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.statistics " +
      "WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?",
    { replacements: [table, indexName], type: "SELECT" }
  );
  return Number(rows[0]?.total || 0) > 0;
}

async function addIndexIfMissing(queryInterface, table, fields, options = {}) {
  const name =
    options.name ||
    `${table}_${fields.join("_")}`.replace(/[^A-Za-z0-9_]/g, "").slice(0, 60);
  if (await indexExists(queryInterface, table, name)) return;
  await queryInterface.addIndex(table, fields, { ...options, name });
}

async function foreignKeyExists(queryInterface, table, constraintName) {
  if (!(await tableExists(queryInterface, table))) return false;
  const rows = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
      "WHERE constraint_schema = DATABASE() AND table_name = ? " +
      "AND constraint_name = ? AND constraint_type = 'FOREIGN KEY'",
    { replacements: [table, constraintName], type: "SELECT" }
  );
  return Number(rows[0]?.total || 0) > 0;
}

async function addColumnIfMissing(queryInterface, table, column, definition) {
  if (await columnExists(queryInterface, table, column)) return;
  await queryInterface.addColumn(table, column, definition);
}

/** TiDB cannot add a column and its foreign key in one statement. */
async function addForeignKeyIfMissing(
  queryInterface,
  table,
  constraintName,
  { fields, references, onDelete = "SET NULL", onUpdate = "CASCADE" }
) {
  if (await foreignKeyExists(queryInterface, table, constraintName)) return;
  await queryInterface.addConstraint(table, {
    fields,
    type: "foreign key",
    name: constraintName,
    references,
    onDelete,
    onUpdate,
  });
}

async function findRole(queryInterface, slug) {
  const rows = await q(queryInterface).query(
    "SELECT id, name, slug FROM roles WHERE slug = ? LIMIT 1",
    { replacements: [slug], type: "SELECT" }
  );
  return rows[0] || null;
}

async function upsertPermission(queryInterface, roleId, module, flags) {
  const [canView, canCreate, canUpdate, canDelete] = flags;
  const existing = await q(queryInterface).query(
    "SELECT id FROM role_permissions WHERE role_id = ? AND module = ? LIMIT 1",
    { replacements: [roleId, module], type: "SELECT" }
  );
  if (existing[0]) {
    await q(queryInterface).query(
      "UPDATE role_permissions SET can_view = ?, can_create = ?, can_update = ?, can_delete = ? WHERE id = ?",
      { replacements: [canView, canCreate, canUpdate, canDelete, existing[0].id] }
    );
    return;
  }
  await q(queryInterface).query(
    "INSERT INTO role_permissions (role_id, module, can_view, can_create, can_update, can_delete, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())",
    { replacements: [roleId, module, canView, canCreate, canUpdate, canDelete] }
  );
}

export async function up({ queryInterface, DataTypes }) {
  /* ── 1. attendance: breaks, overtime, corrections ──────────────────────── */
  await addColumnIfMissing(queryInterface, "attendance", "break_started_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "attendance", "break_ended_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "attendance", "break_minutes", {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    defaultValue: 0,
  });
  await addColumnIfMissing(queryInterface, "attendance", "overtime_minutes", {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    defaultValue: 0,
  });
  await addColumnIfMissing(queryInterface, "attendance", "is_corrected", {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });
  await addColumnIfMissing(queryInterface, "attendance", "corrected_by", {
    type: DataTypes.INTEGER,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "attendance", "correction_reason", {
    type: DataTypes.STRING(255),
    allowNull: true,
  });
  await addForeignKeyIfMissing(
    queryInterface,
    "attendance",
    "attendance_corrected_by_foreign_idx",
    { fields: ["corrected_by"], references: { table: "users", field: "id" } }
  );
  await addIndexIfMissing(queryInterface, "attendance", ["work_date", "status"], {
    name: "attendance_work_date_status",
  });

  /* ── 2. pos_orders: kitchen workflow ──────────────────────────────────── */
  const kitchenStatus = {
    type: DataTypes.ENUM(
      "pending",
      "accepted",
      "preparing",
      "ready",
      "completed",
      "cancelled"
    ),
    allowNull: false,
    defaultValue: "pending",
  };
  await addColumnIfMissing(queryInterface, "pos_orders", "kitchen_status", kitchenStatus);
  await addColumnIfMissing(queryInterface, "pos_orders", "kitchen_priority", {
    type: DataTypes.ENUM("normal", "rush"),
    allowNull: false,
    defaultValue: "normal",
  });
  for (const column of [
    "kitchen_accepted_at",
    "kitchen_started_at",
    "kitchen_ready_at",
    "kitchen_completed_at",
    "kitchen_cancelled_at",
  ]) {
    await addColumnIfMissing(queryInterface, "pos_orders", column, {
      type: DataTypes.DATE,
      allowNull: true,
    });
  }
  await addColumnIfMissing(queryInterface, "pos_orders", "kitchen_cancelled_by", {
    type: DataTypes.INTEGER,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "pos_orders", "kitchen_cancel_reason", {
    type: DataTypes.STRING(255),
    allowNull: true,
  });
  await addForeignKeyIfMissing(
    queryInterface,
    "pos_orders",
    "pos_orders_kitchen_cancelled_by_foreign_idx",
    {
      fields: ["kitchen_cancelled_by"],
      references: { table: "users", field: "id" },
    }
  );
  await addIndexIfMissing(queryInterface, "pos_orders", ["kitchen_status", "created_at"], {
    name: "pos_orders_kitchen_status_created",
  });

  /* item-level preparation tracking */
  await addColumnIfMissing(queryInterface, "pos_order_items", "kitchen_status", {
    ...kitchenStatus,
  });
  await addColumnIfMissing(queryInterface, "pos_order_items", "kitchen_ready_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addIndexIfMissing(queryInterface, "pos_order_items", ["order_id", "kitchen_status"], {
    name: "pos_order_items_order_kitchen",
  });

  /* Legacy back-fill: never replay already-closed orders on the KDS. */
  await q(queryInterface).query(
    "UPDATE pos_orders SET kitchen_status = 'completed' " +
      "WHERE kitchen_status = 'pending' AND status = 'paid'"
  );
  await q(queryInterface).query(
    "UPDATE pos_orders SET kitchen_status = 'cancelled' " +
      "WHERE kitchen_status = 'pending' AND status IN ('voided', 'refunded')"
  );
  await q(queryInterface).query(
    "UPDATE pos_order_items i JOIN pos_orders o ON o.id = i.order_id " +
      "SET i.kitchen_status = o.kitchen_status " +
      "WHERE i.kitchen_status = 'pending' AND o.kitchen_status IN ('completed', 'cancelled')"
  );

  /* ── 3. payroll periods ───────────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "payroll_periods"))) {
    await queryInterface.createTable("payroll_periods", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
      label: { type: DataTypes.STRING(120), allowNull: true },
      period_start: { type: DataTypes.DATEONLY, allowNull: false },
      period_end: { type: DataTypes.DATEONLY, allowNull: false },
      pay_date: { type: DataTypes.DATEONLY, allowNull: true },
      status: {
        type: DataTypes.ENUM(
          "draft",
          "pending_approval",
          "approved",
          "paid",
          "cancelled"
        ),
        allowNull: false,
        defaultValue: "draft",
      },
      // Compensation rules captured per period. No default rates are invented.
      config: { type: DataTypes.TEXT, allowNull: true },
      total_gross: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
      },
      total_deductions: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
      },
      total_net: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
      },
      notes: { type: DataTypes.STRING(255), allowNull: true },
      created_by: { type: DataTypes.INTEGER, allowNull: true },
      submitted_by: { type: DataTypes.INTEGER, allowNull: true },
      submitted_at: { type: DataTypes.DATE, allowNull: true },
      approved_by: { type: DataTypes.INTEGER, allowNull: true },
      approved_at: { type: DataTypes.DATE, allowNull: true },
      paid_by: { type: DataTypes.INTEGER, allowNull: true },
      paid_at: { type: DataTypes.DATE, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, "payroll_periods", ["period_start", "period_end"], {
    name: "payroll_periods_range",
  });

  /* ── 4. payroll items ─────────────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "payroll_items"))) {
    await queryInterface.createTable("payroll_items", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      period_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "payroll_periods", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      employee_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "employees", key: "id" },
        onDelete: "RESTRICT",
        onUpdate: "CASCADE",
      },
      employee_no: { type: DataTypes.STRING(30), allowNull: false },
      employee_name: { type: DataTypes.STRING(160), allowNull: false },
      pay_type: { type: DataTypes.STRING(20), allowNull: false },
      base_rate: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
      days_worked: { type: DataTypes.DECIMAL(6, 2), allowNull: false, defaultValue: 0 },
      hours_worked: { type: DataTypes.DECIMAL(8, 2), allowNull: false, defaultValue: 0 },
      overtime_minutes: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        defaultValue: 0,
      },
      late_minutes: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        defaultValue: 0,
      },
      absent_days: { type: DataTypes.DECIMAL(6, 2), allowNull: false, defaultValue: 0 },
      basic_pay: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      overtime_pay: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
      },
      allowances_total: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
      },
      deductions_total: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
      },
      gross_pay: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      net_pay: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      configuration_complete: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      warnings: { type: DataTypes.TEXT, allowNull: true },
      snapshot: { type: DataTypes.TEXT, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, "payroll_items", ["period_id", "employee_id"], {
    name: "payroll_items_period_employee",
    unique: true,
  });
  await addIndexIfMissing(queryInterface, "payroll_items", ["employee_id"], {
    name: "payroll_items_employee",
  });

  /* ── 5. payroll adjustments ───────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "payroll_adjustments"))) {
    await queryInterface.createTable("payroll_adjustments", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      period_item_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "payroll_items", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      kind: {
        type: DataTypes.ENUM("allowance", "deduction"),
        allowNull: false,
      },
      label: { type: DataTypes.STRING(120), allowNull: false },
      amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      note: { type: DataTypes.STRING(255), allowNull: true },
      created_by: { type: DataTypes.INTEGER, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, "payroll_adjustments", ["period_item_id"], {
    name: "payroll_adjustments_item",
  });

  /* ── 6. sixth role: Kitchen Staff ─────────────────────────────────────── */
  let kitchenRole = await findRole(queryInterface, "kitchen_staff");
  if (!kitchenRole) {
    await q(queryInterface).query(
      "INSERT INTO roles (name, slug, description, is_system, created_at, updated_at) " +
        "VALUES ('Kitchen Staff', 'kitchen_staff', " +
        "'Kitchen display and food preparation only. No HR, payroll or settings access.', 1, NOW(), NOW())"
    );
    kitchenRole = await findRole(queryInterface, "kitchen_staff");
  }

  const grants = [
    ["administrator", "payroll", [1, 1, 1, 1]],
    ["administrator", "kitchen", [1, 1, 1, 1]],
    ["hr_staff", "payroll", [1, 1, 1, 1]],
    ["cashier", "kitchen", [1, 0, 0, 0]],
    ["kitchen_staff", "dashboard", [1, 0, 0, 0]],
    ["kitchen_staff", "kitchen", [1, 1, 1, 1]],
  ];
  for (const [slug, module, flags] of grants) {
    const role = slug === "kitchen_staff" ? kitchenRole : await findRole(queryInterface, slug);
    if (!role) continue;
    await upsertPermission(queryInterface, role.id, module, flags);
  }

  await q(queryInterface).query(
    "INSERT INTO audit_logs (user_id, action, module, entity_type, entity_id, description, metadata, ip_address, created_at, updated_at) " +
      "VALUES (NULL, 'schema.attendance_payroll_kitchen', 'admin', 'migration', NULL, ?, ?, NULL, NOW(), NOW())",
    {
      replacements: [
        "Added attendance breaks/corrections, payroll periods/items/adjustments, kitchen workflow and the Kitchen Staff role.",
        JSON.stringify({ migration: "014-attendance-payroll-kitchen" }),
      ],
    }
  );
}

export async function down({ queryInterface }) {
  // Only the columns/tables added here are removed. Business rows in existing
  // tables (attendance, pos_orders) are never deleted by a rollback.
  for (const table of ["payroll_adjustments", "payroll_items", "payroll_periods"]) {
    if (await tableExists(queryInterface, table)) {
      await queryInterface.dropTable(table);
    }
  }

  const kitchenRole = await findRole(queryInterface, "kitchen_staff");
  if (kitchenRole) {
    await q(queryInterface).query("DELETE FROM role_permissions WHERE role_id = ?", {
      replacements: [kitchenRole.id],
    });
    await q(queryInterface).query(
      "DELETE FROM roles WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE role_id = ?)",
      { replacements: [kitchenRole.id, kitchenRole.id] }
    );
  }
  for (const [slug, module] of [
    ["administrator", "payroll"],
    ["administrator", "kitchen"],
    ["hr_staff", "payroll"],
    ["cashier", "kitchen"],
  ]) {
    const role = await findRole(queryInterface, slug);
    if (!role) continue;
    await q(queryInterface).query(
      "DELETE FROM role_permissions WHERE role_id = ? AND module = ?",
      { replacements: [role.id, module] }
    );
  }
}
