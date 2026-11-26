/**
 * 011 — Opening stock as a first-class, one-time event.
 *
 * Opening stock must never be confused with an ordinary adjustment: it is a
 * documented physical count, it happens once per branch and item, and it must
 * be impossible to import twice.
 *
 *   opening_stock_batches
 *     branch_code, inventory_item_id, quantity, unit, unit_cost,
 *     counted_on, source_document_ref, authorized_verifier, recorded_on,
 *     verification_status
 *     UNIQUE (branch_code, inventory_item_id)      ← the one-time guard
 *     UNIQUE (batch_no)                            ← human reference
 *
 * `branch_code` is a string rather than `branch_id` on purpose: migration 009
 * creates `branches` but no branch row exists yet, and the guard must work
 * before multi-branch activation. When `branches` is populated, `branch_id`
 * can be added and backfilled without changing the guard's meaning.
 *
 * `stock_movements.type` gains its own `opening` value so opening balances are
 * never reported as `receive` or `adjustment`.
 *
 *   purchase_invoices
 *     supplier_id, invoice_no  UNIQUE (supplier_id, invoice_no)  ← invoice-level
 *     dedupe for future purchase imports; unused by the app today.
 *
 * Structure + enum widening only. No row is created, and no existing movement
 * changes type.
 */

const OPENING_TYPE_DDL =
  "ALTER TABLE `stock_movements` MODIFY `type` " +
  "ENUM('receive','issue','adjustment','waste','sale','restore','count','opening') NOT NULL";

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
  if (!(await tableExists(queryInterface, "opening_stock_batches"))) {
    await queryInterface.createTable("opening_stock_batches", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      batch_no: { type: DataTypes.STRING(30), allowNull: false, unique: true },
      branch_code: { type: DataTypes.STRING(120), allowNull: false },
      inventory_item_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "inventory_items", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
      unit: { type: DataTypes.STRING(10), allowNull: false },
      unit_cost: { type: DataTypes.DECIMAL(10, 4), allowNull: true },
      counted_on: { type: DataTypes.DATEONLY, allowNull: false },
      source_document_ref: { type: DataTypes.STRING(255), allowNull: false },
      authorized_verifier: { type: DataTypes.STRING(120), allowNull: false },
      recorded_on: { type: DataTypes.DATEONLY, allowNull: false },
      verification_status: { type: DataTypes.STRING(30), allowNull: false },
      import_batch_id: { type: DataTypes.INTEGER, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });

    await queryInterface.addIndex(
      "opening_stock_batches",
      ["branch_code", "inventory_item_id"],
      { unique: true, name: "opening_stock_batches_branch_item" }
    );
  }

  if (await tableExists(queryInterface, "stock_movements")) {
    const description = await queryInterface.describeTable("stock_movements");
    const type = String(description.type?.type || "");
    if (!type.includes("'opening'")) {
      await q(queryInterface).query(OPENING_TYPE_DDL);
    }
  }

  if (!(await tableExists(queryInterface, "purchase_invoices"))) {
    await queryInterface.createTable("purchase_invoices", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      supplier_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "suppliers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      invoice_no: { type: DataTypes.STRING(80), allowNull: false },
      received_on: { type: DataTypes.DATEONLY, allowNull: true },
      source_document_ref: { type: DataTypes.STRING(255), allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });

    await queryInterface.addIndex(
      "purchase_invoices",
      ["supplier_id", "invoice_no"],
      { unique: true, name: "purchase_invoices_supplier_invoice" }
    );
  }
}

export async function down({ queryInterface }) {
  if (await tableExists(queryInterface, "stock_movements")) {
    const [opening] = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM `stock_movements` WHERE `type` = 'opening'",
      { type: "SELECT" }
    );
    if (Number(opening[0]?.total || 0) > 0) {
      throw new Error(
        "Refusing to narrow the stock movement enum while opening movements exist."
      );
    }
    await q(queryInterface).query(
      "ALTER TABLE `stock_movements` MODIFY `type` " +
        "ENUM('receive','issue','adjustment','waste','sale','restore','count') NOT NULL"
    );
  }

  for (const table of ["purchase_invoices", "opening_stock_batches"]) {
    if (!(await tableExists(queryInterface, table))) continue;
    const [rows] = await q(queryInterface).query(
      `SELECT COUNT(*) AS total FROM \`${table}\``,
      { type: "SELECT" }
    );
    if (Number(rows[0]?.total || 0) > 0) {
      throw new Error(`Refusing to drop \`${table}\` while rows exist.`);
    }
    await queryInterface.dropTable(table);
  }
}
