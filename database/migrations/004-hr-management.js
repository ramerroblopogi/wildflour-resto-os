/**
 * 004 — HR management (additive only).
 *
 * The baseline already contained employees, departments, positions, attendance,
 * shifts and leave_requests. This migration extends them; it never recreates or
 * drops them, and it never overwrites an existing row.
 *
 * Creates:
 *   leave_types                 configurable leave policy per leave type
 *   employee_status_history     auditable employment-status timeline
 *
 * Adds to employees:
 *   separation_date, separation_reason
 *
 * Adds to attendance:
 *   shift_id, late_minutes, undertime_minutes, worked_minutes
 *   + UNIQUE (employee_id, work_date) so one employee has one row per day
 *
 * Adds to shifts:
 *   index (employee_id, shift_date, start_time) for overlap lookups
 *
 * Adds to leave_requests:
 *   days_count (backfilled), index (employee_id, start_date, end_date),
 *   FK reviewed_by -> users (only when no orphan value exists)
 *
 * Adds to users:
 *   UNIQUE (employee_id) so one employee maps to at most one account
 *
 * Seeds:
 *   leave_types rows matching the existing leave_type enum. Allowances and
 *   maximum-days values are NULL: no company or legal entitlement is assumed.
 *   HR may set them later through the UI.
 *   hr_* settings (timezone, default work hours, grace, week start, max shift)
 *
 * Permissions: no role_permissions row is added. The `hr` module already
 * exists for all six roles and already carries the required flags.
 *
 * MySQL DDL auto-commits, so every step checks first and is re-runnable.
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

/** True when any unique index already covers exactly these columns. */
async function hasUniqueIndexOn(queryInterface, table, fields) {
  if (!(await tableExists(queryInterface, table))) return false;
  const rows = await q(queryInterface).query(
    "SELECT index_name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns, " +
      "MAX(non_unique) AS non_unique FROM information_schema.statistics " +
      "WHERE table_schema = DATABASE() AND table_name = ? GROUP BY index_name",
    { replacements: [table], type: "SELECT" }
  );
  const target = fields.join(",");
  return rows.some(
    (row) => Number(row.non_unique) === 0 && String(row.columns) === target
  );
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
  // TiDB cannot add a column and a foreign key on it in one ALTER (Error 1072),
  // so the constraint is a separate statement. MySQL accepts both forms.
  const { references, onDelete, onUpdate, ...columnDefinition } = definition;
  await queryInterface.addColumn(table, column, columnDefinition);
  if (!references) return;
  const name = `${table}_${column}_foreign_idx`;
  const [existing] = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
      "WHERE constraint_schema = DATABASE() AND table_name = ? AND constraint_name = ?",
    { replacements: [table, name], type: "SELECT" }
  );
  if (Number(existing[0]?.total || 0) > 0) return;
  await queryInterface.addConstraint(table, {
    fields: [column],
    type: "foreign key",
    name,
    references: {
      table: references.model || references.table,
      field: references.key || references.field,
    },
    onDelete,
    onUpdate,
  });
}

async function addIndexIfMissing(queryInterface, table, fields, options = {}) {
  const name =
    options.name ||
    `${table}_${fields.join("_")}`.replace(/[^A-Za-z0-9_]/g, "").slice(0, 60);
  if (await indexExists(queryInterface, table, name)) return;
  await queryInterface.addIndex(table, fields, { ...options, name });
}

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

/** Fails loudly instead of deleting data when a unique constraint cannot hold. */
async function assertNoDuplicates(queryInterface, sql, message) {
  const rows = await q(queryInterface).query(sql, { type: "SELECT" });
  if (rows.length) {
    throw new Error(
      `${message} (${rows
        .map((row) => JSON.stringify(row))
        .slice(0, 5)
        .join(", ")})`
    );
  }
}

export async function up({ queryInterface, DataTypes, sequelize }) {
  /* ── 1. leave_types ────────────────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "leave_types"))) {
    await queryInterface.createTable("leave_types", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      code: { type: DataTypes.STRING(30), allowNull: false },
      name: { type: DataTypes.STRING(80), allowNull: false },
      description: { type: DataTypes.STRING(255), allowNull: true },
      is_paid: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      annual_allowance_days: {
        type: DataTypes.DECIMAL(6, 2),
        allowNull: true,
      },
      max_days_per_request: {
        type: DataTypes.DECIMAL(6, 2),
        allowNull: true,
      },
      requires_approval: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      is_active: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  if (!(await hasUniqueIndexOn(queryInterface, "leave_types", ["code"]))) {
    await addIndexIfMissing(queryInterface, "leave_types", ["code"], {
      name: "leave_types_code",
      unique: true,
    });
  }
  await addIndexIfMissing(queryInterface, "leave_types", ["is_active"], {
    name: "leave_types_is_active",
  });

  // Codes match the existing leave_requests.leave_type enum values.
  await q(queryInterface).query(
    "INSERT IGNORE INTO `leave_types` " +
      "(`code`, `name`, `description`, `is_paid`, `annual_allowance_days`, " +
      "`max_days_per_request`, `requires_approval`, `is_active`, `created_at`, `updated_at`) VALUES " +
      "('vacation', 'Vacation leave', 'Planned time away from work.', 0, NULL, NULL, 1, 1, NOW(), NOW()), " +
      "('sick', 'Sick leave', 'Leave taken for illness or recovery.', 0, NULL, NULL, 1, 1, NOW(), NOW()), " +
      "('emergency', 'Emergency leave', 'Unplanned leave for urgent personal matters.', 0, NULL, NULL, 1, 1, NOW(), NOW()), " +
      "('unpaid', 'Unpaid leave', 'Leave without pay.', 0, NULL, NULL, 1, 1, NOW(), NOW()), " +
      "('other', 'Other leave', 'Any other leave arrangement.', 0, NULL, NULL, 1, 1, NOW(), NOW())"
  );

  /* ── 2. employee_status_history ────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "employee_status_history"))) {
    await queryInterface.createTable("employee_status_history", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      employee_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "employees", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      from_status: { type: DataTypes.STRING(20), allowNull: true },
      to_status: { type: DataTypes.STRING(20), allowNull: false },
      reason: { type: DataTypes.STRING(255), allowNull: true },
      changed_by: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "users", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      effective_date: { type: DataTypes.DATEONLY, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(
    queryInterface,
    "employee_status_history",
    ["employee_id", "created_at"],
    { name: "employee_status_history_employee_created" }
  );

  /* ── 3. employees: separation fields ───────────────────────────────────── */
  await addColumnIfMissing(queryInterface, "employees", "separation_date", {
    type: DataTypes.DATEONLY,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "employees", "separation_reason", {
    type: DataTypes.STRING(255),
    allowNull: true,
  });

  /* ── 4. attendance: one row per employee per day ───────────────────────── */
  await addColumnIfMissing(queryInterface, "attendance", "shift_id", {
    type: DataTypes.INTEGER,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "attendance", "late_minutes", {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    defaultValue: 0,
  });
  await addColumnIfMissing(queryInterface, "attendance", "undertime_minutes", {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    defaultValue: 0,
  });
  await addColumnIfMissing(queryInterface, "attendance", "worked_minutes", {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });

  await addForeignKeyIfMissing(
    queryInterface,
    "attendance",
    "attendance_shift_id_foreign",
    {
      fields: ["shift_id"],
      references: { table: "shifts", field: "id" },
      onDelete: "SET NULL",
    }
  );

  await assertNoDuplicates(
    queryInterface,
    "SELECT employee_id, work_date, COUNT(*) AS total FROM `attendance` " +
      "WHERE work_date IS NOT NULL GROUP BY employee_id, work_date HAVING total > 1",
    "Cannot add UNIQUE(attendance.employee_id, work_date): duplicate attendance rows exist"
  );
  if (!(await hasUniqueIndexOn(queryInterface, "attendance", ["employee_id", "work_date"]))) {
    await addIndexIfMissing(queryInterface, "attendance", ["employee_id", "work_date"], {
      name: "attendance_employee_work_date_unique",
      unique: true,
    });
  }
  await addIndexIfMissing(queryInterface, "attendance", ["work_date", "status"], {
    name: "attendance_work_date_status",
  });

  /* ── 5. shifts: overlap lookups ────────────────────────────────────────── */
  await addIndexIfMissing(
    queryInterface,
    "shifts",
    ["employee_id", "shift_date", "start_time"],
    { name: "shifts_employee_date_start" }
  );

  /* ── 6. leave_requests: duration, configurable type + review FK ────────── */
  // The baseline stored leave_type as a fixed ENUM, which cannot hold a leave
  // type configured later through the UI. Widening it to VARCHAR(30) keeps
  // every existing value and is the only way to make leave types configurable.
  const leaveTypeColumn = await q(queryInterface).query(
    "SHOW COLUMNS FROM `leave_requests` LIKE 'leave_type'",
    { type: "SELECT" }
  );
  if (String(leaveTypeColumn[0]?.Type || "").toLowerCase().startsWith("enum(")) {
    await q(queryInterface).query(
      "ALTER TABLE `leave_requests` MODIFY COLUMN `leave_type` " +
        "VARCHAR(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci " +
        "NOT NULL DEFAULT 'vacation'"
    );
  }

  await addColumnIfMissing(queryInterface, "leave_requests", "days_count", {
    type: DataTypes.DECIMAL(6, 2),
    allowNull: true,
  });
  await q(queryInterface).query(
    "UPDATE `leave_requests` SET `days_count` = DATEDIFF(`end_date`, `start_date`) + 1 " +
      "WHERE `days_count` IS NULL AND `start_date` IS NOT NULL AND `end_date` IS NOT NULL"
  );
  await addIndexIfMissing(
    queryInterface,
    "leave_requests",
    ["employee_id", "start_date", "end_date"],
    { name: "leave_requests_employee_range" }
  );

  const orphanReviews = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM `leave_requests` lr " +
      "LEFT JOIN `users` u ON u.id = lr.reviewed_by " +
      "WHERE lr.reviewed_by IS NOT NULL AND u.id IS NULL",
    { type: "SELECT" }
  );
  if (Number(orphanReviews[0]?.total || 0) === 0) {
    await addForeignKeyIfMissing(
      queryInterface,
      "leave_requests",
      "leave_requests_reviewed_by_foreign",
      {
        fields: ["reviewed_by"],
        references: { table: "users", field: "id" },
        onDelete: "SET NULL",
      }
    );
  }

  /* ── 7. users: one employee ↔ at most one account ──────────────────────── */
  await assertNoDuplicates(
    queryInterface,
    "SELECT employee_id, COUNT(*) AS total FROM `users` " +
      "WHERE employee_id IS NOT NULL GROUP BY employee_id HAVING total > 1",
    "Cannot add UNIQUE(users.employee_id): several accounts point at one employee"
  );
  if (!(await hasUniqueIndexOn(queryInterface, "users", ["employee_id"]))) {
    await addIndexIfMissing(queryInterface, "users", ["employee_id"], {
      name: "users_employee_id_unique",
      unique: true,
    });
  }

  /* ── 8. settings (never overwrite an existing value) ───────────────────── */
  if (await tableExists(queryInterface, "settings")) {
    await q(queryInterface).query(
      "INSERT IGNORE INTO `settings` (`key`, `value`, `group`, `label`, `type`, `created_at`, `updated_at`) VALUES " +
        "('hr_timezone', 'Asia/Manila', 'hr', 'HR timezone for attendance and shifts', 'text', NOW(), NOW()), " +
        "('hr_work_start', '09:00', 'hr', 'Default work start when no shift is scheduled', 'time', NOW(), NOW()), " +
        "('hr_work_end', '18:00', 'hr', 'Default work end when no shift is scheduled', 'time', NOW(), NOW()), " +
        "('hr_grace_minutes', '5', 'hr', 'Grace period before a clock-in counts as late', 'number', NOW(), NOW()), " +
        "('hr_week_starts_on', '1', 'hr', 'First weekday (1 = Monday, 0 = Sunday)', 'number', NOW(), NOW()), " +
        "('hr_max_shift_minutes', '720', 'hr', 'Longest shift that may be scheduled', 'number', NOW(), NOW())"
    );
  }

  void sequelize;
  void DataTypes;
}

export async function down({ queryInterface }) {
  // Refuse to drop tables that hold real employee history.
  for (const table of ["leave_types", "employee_status_history"]) {
    if (!(await tableExists(queryInterface, table))) continue;
    const rows = await q(queryInterface).query(
      `SELECT COUNT(*) AS total FROM \`${table}\``,
      { type: "SELECT" }
    );
    if (Number(rows[0]?.total || 0) > 0) {
      throw new Error(
        `Refusing to roll back 004 while ${table} still contains rows; export them first.`
      );
    }
  }

  if (await foreignKeyExists(queryInterface, "attendance", "attendance_shift_id_foreign")) {
    await queryInterface.removeConstraint("attendance", "attendance_shift_id_foreign");
  }
  if (
    await foreignKeyExists(
      queryInterface,
      "leave_requests",
      "leave_requests_reviewed_by_foreign"
    )
  ) {
    await queryInterface.removeConstraint(
      "leave_requests",
      "leave_requests_reviewed_by_foreign"
    );
  }

  for (const [table, index] of [
    ["attendance", "attendance_employee_work_date_unique"],
    ["attendance", "attendance_work_date_status"],
    ["shifts", "shifts_employee_date_start"],
    ["leave_requests", "leave_requests_employee_range"],
    ["users", "users_employee_id_unique"],
    ["leave_types", "leave_types_code"],
    ["leave_types", "leave_types_is_active"],
    [
      "employee_status_history",
      "employee_status_history_employee_created",
    ],
  ]) {
    if (await indexExists(queryInterface, table, index)) {
      await queryInterface.removeIndex(table, index);
    }
  }

  for (const column of [
    "worked_minutes",
    "undertime_minutes",
    "late_minutes",
    "shift_id",
  ]) {
    if (await columnExists(queryInterface, "attendance", column)) {
      await queryInterface.removeColumn("attendance", column);
    }
  }
  if (await columnExists(queryInterface, "leave_requests", "days_count")) {
    await queryInterface.removeColumn("leave_requests", "days_count");
  }
  for (const column of ["separation_reason", "separation_date"]) {
    if (await columnExists(queryInterface, "employees", column)) {
      await queryInterface.removeColumn("employees", column);
    }
  }

  for (const table of ["employee_status_history", "leave_types"]) {
    if (await tableExists(queryInterface, table)) {
      await queryInterface.dropTable(table);
    }
  }
}
