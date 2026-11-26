/**
 * 002 — Authentication hardening (additive only).
 *
 * Adds:
 *   users.failed_login_count  INT UNSIGNED NOT NULL DEFAULT 0
 *   users.locked_until        DATETIME NULL
 *   users.password_changed_at DATETIME NULL
 *   sessions                  persistent express-session store table
 *
 * No existing column or row is modified or removed.
 */
async function columnExists(queryInterface, table, column) {
  const description = await queryInterface.describeTable(table);
  return Boolean(description[column]);
}

export async function up({ queryInterface, DataTypes }) {
  if (!(await columnExists(queryInterface, "users", "failed_login_count"))) {
    await queryInterface.addColumn("users", "failed_login_count", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      after: "last_login_at",
    });
  }

  if (!(await columnExists(queryInterface, "users", "locked_until"))) {
    await queryInterface.addColumn("users", "locked_until", {
      type: DataTypes.DATE,
      allowNull: true,
      after: "failed_login_count",
    });
  }

  if (!(await columnExists(queryInterface, "users", "password_changed_at"))) {
    await queryInterface.addColumn("users", "password_changed_at", {
      type: DataTypes.DATE,
      allowNull: true,
      after: "locked_until",
    });
  }

  const tables = await queryInterface.showAllTables();
  const hasSessions = tables.some((table) =>
    (typeof table === "string" ? table : table.table_name)
      ?.toLowerCase() === "sessions"
  );

  if (!hasSessions) {
    await queryInterface.createTable("sessions", {
      sid: { type: DataTypes.STRING(128), primaryKey: true, allowNull: false },
      expires: { type: DataTypes.DATE, allowNull: true },
      data: { type: DataTypes.TEXT("medium"), allowNull: true },
    });
  }
}

export async function down({ queryInterface, DataTypes }) {
  const tables = await queryInterface.showAllTables();
  const hasSessions = tables.some((table) =>
    (typeof table === "string" ? table : table.table_name)
      ?.toLowerCase() === "sessions"
  );
  if (hasSessions) await queryInterface.dropTable("sessions");

  for (const column of ["password_changed_at", "locked_until", "failed_login_count"]) {
    if (await columnExists(queryInterface, "users", column)) {
      await queryInterface.removeColumn("users", column);
    }
  }
  void DataTypes;
}
