/**
 * 010 — Branch-specific, effective-dated menu prices (structure only).
 *
 * `menu_items.price` is a single DECIMAL(10,2) for the whole system, so one
 * number has to serve every branch. This migration adds a price history table
 * without touching `menu_items.price`, which stays the default/single-branch
 * price until a later, approved change starts reading this table.
 *
 *   menu_item_prices
 *     menu_item_id, branch_id, price, effective_from
 *     UNIQUE (menu_item_id, branch_id, effective_from)
 *
 * No row is inserted and no query reads it yet.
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

export async function up({ queryInterface, DataTypes }) {
  if (await tableExists(queryInterface, "menu_item_prices")) return;

  await queryInterface.createTable("menu_item_prices", {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    menu_item_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "menu_items", key: "id" },
      onDelete: "CASCADE",
      onUpdate: "CASCADE",
    },
    branch_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "branches", key: "id" },
      onDelete: "CASCADE",
      onUpdate: "CASCADE",
    },
    price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
    effective_from: { type: DataTypes.DATEONLY, allowNull: false },
    source_url: { type: DataTypes.STRING(255), allowNull: true },
    source_classification: { type: DataTypes.STRING(30), allowNull: true },
    verified_by: { type: DataTypes.STRING(120), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex(
    "menu_item_prices",
    ["menu_item_id", "branch_id", "effective_from"],
    { unique: true, name: "menu_item_prices_item_branch_from" }
  );
}

export async function down({ queryInterface }) {
  if (!(await tableExists(queryInterface, "menu_item_prices"))) return;

  const [rows] = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM `menu_item_prices`",
    { type: "SELECT" }
  );
  if (Number(rows[0]?.total || 0) > 0) {
    throw new Error("Refusing to drop `menu_item_prices` while price rows exist.");
  }
  await queryInterface.dropTable("menu_item_prices");
}
