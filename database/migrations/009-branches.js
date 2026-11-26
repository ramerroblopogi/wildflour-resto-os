/**
 * 009 — Branch master (structure only, inert).
 *
 * The application is single-branch and configured for BGC via `settings`.
 * Multi-branch support is a much larger change: stock balances, menu prices,
 * table labels, orders and reports all assume one location. Adding half of it
 * would let existing rows be silently misattributed, which is worse than not
 * having it.
 *
 * This migration therefore creates ONLY the structure:
 *
 *   branches                     master table (no rows are inserted here)
 *   inventory_items.branch_id    nullable, unused by every current query
 *   suppliers.branch_id          nullable, unused by every current query
 *   stock_movements.branch_id    nullable, unused by every current query
 *
 * Deliberately NOT done here, because each one changes behaviour and belongs to
 * a separate, approved activation change:
 *
 *   - seeding a BGC branch row (business reference data, imported separately);
 *   - backfilling branch_id (there is no branch row to point at yet);
 *   - stock_balances (moving quantity_on_hand out of inventory_items);
 *   - restaurant_tables.label UNIQUE → (branch_id, label). Changing it now
 *     would WEAKEN the constraint: MySQL treats NULLs as distinct in a unique
 *     index, so two rows with branch_id NULL and the same label would both be
 *     accepted. The composite key must land together with the backfill.
 *   - branch_id on pos_orders / reservations / restaurant_tables;
 *   - any change to POS, inventory services or reports.
 *
 * No row is created, updated or deleted.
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

async function addBranchColumn(queryInterface, DataTypes, table) {
  if (!(await tableExists(queryInterface, table))) return;
  const description = await queryInterface.describeTable(table);
  if (description.branch_id) return;

  await queryInterface.addColumn(table, "branch_id", {
    type: DataTypes.INTEGER,
    allowNull: true,
  });

  const [constraints] = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
      "WHERE constraint_schema = DATABASE() AND table_name = ? AND constraint_name = ?",
    { replacements: [table, `${table}_branch_id_foreign`] }
  );
  if (Number(constraints[0]?.total || 0) === 0) {
    await queryInterface.addConstraint(table, {
      fields: ["branch_id"],
      type: "foreign key",
      name: `${table}_branch_id_foreign`,
      references: { table: "branches", field: "id" },
      onDelete: "SET NULL",
      onUpdate: "CASCADE",
    });
  }
}

export async function up({ queryInterface, DataTypes }) {
  if (!(await tableExists(queryInterface, "branches"))) {
    await queryInterface.createTable("branches", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      code: { type: DataTypes.STRING(30), allowNull: false, unique: true },
      name: { type: DataTypes.STRING(120), allowNull: false },
      address: { type: DataTypes.STRING(255), allowNull: true },
      phone: { type: DataTypes.STRING(40), allowNull: true },
      timezone: {
        type: DataTypes.STRING(60),
        allowNull: false,
        defaultValue: "Asia/Manila",
      },
      opens_at: { type: DataTypes.TIME, allowNull: true },
      closes_at: { type: DataTypes.TIME, allowNull: true },
      is_active: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }

  for (const table of ["inventory_items", "suppliers", "stock_movements"]) {
    await addBranchColumn(queryInterface, DataTypes, table);
  }
}

export async function down({ queryInterface }) {
  for (const table of ["stock_movements", "suppliers", "inventory_items"]) {
    if (!(await tableExists(queryInterface, table))) continue;
    const description = await queryInterface.describeTable(table);
    if (!description.branch_id) continue;

    const [rows] = await q(queryInterface).query(
      `SELECT COUNT(*) AS total FROM \`${table}\` WHERE branch_id IS NOT NULL`,
      { type: "SELECT" }
    );
    if (Number(rows[0]?.total || 0) > 0) {
      throw new Error(
        `Refusing to roll back 009 while ${table}.branch_id is populated.`
      );
    }

    const [constraints] = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
        "WHERE constraint_schema = DATABASE() AND table_name = ? AND constraint_name = ?",
      { replacements: [table, `${table}_branch_id_foreign`] }
    );
    if (Number(constraints[0]?.total || 0) > 0) {
      await queryInterface.removeConstraint(table, `${table}_branch_id_foreign`);
    }
    await queryInterface.removeColumn(table, "branch_id");
  }

  if (await tableExists(queryInterface, "branches")) {
    const [rows] = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM `branches`",
      { type: "SELECT" }
    );
    if (Number(rows[0]?.total || 0) > 0) {
      throw new Error("Refusing to drop `branches` while branch rows exist.");
    }
    await queryInterface.dropTable("branches");
  }
}
