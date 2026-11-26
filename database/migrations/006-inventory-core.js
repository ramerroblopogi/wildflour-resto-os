/**
 * 006 — Inventory core (additive only).
 *
 * The baseline already contained suppliers, recipes, stock_movements,
 * purchase_orders, inventory_counts and inventory_items. This migration adds
 * only what the operational module needs and never rewrites existing rows:
 *
 *   inventory_categories   optional grouping for ingredients/supplies
 *   inventory_items        category_id, expires_at, notes
 *   stock_movements        supplier_id (receiving history), 'issue' movement
 *                          type and a reference lookup index
 *
 * Idempotency of POS deductions is guarded by pos_orders.stock_deducted_at /
 * stock_restored_at (already present in the baseline) inside the same database
 * transaction that records the payment, not by a ledger unique key, so no
 * existing historical row can block this migration.
 *
 * MySQL DDL auto-commits, so every step is checked first and re-runnable.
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

async function addForeignKeyIfMissing(
  queryInterface,
  table,
  constraintName,
  { fields, references, onDelete = "SET NULL", onUpdate = "CASCADE" }
) {
  if (!(await tableExists(queryInterface, table))) return;
  const rows = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
      "WHERE constraint_schema = DATABASE() AND table_name = ? " +
      "AND constraint_name = ? AND constraint_type = 'FOREIGN KEY'",
    { replacements: [table, constraintName], type: "SELECT" }
  );
  if (Number(rows[0]?.total || 0) > 0) return;
  await queryInterface.addConstraint(table, {
    fields,
    type: "foreign key",
    name: constraintName,
    references,
    onDelete,
    onUpdate,
  });
}

export async function up({ queryInterface, DataTypes }) {
  /* ── 1. inventory_categories ───────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "inventory_categories"))) {
    await queryInterface.createTable("inventory_categories", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      name: { type: DataTypes.STRING(80), allowNull: false, unique: true },
      description: { type: DataTypes.STRING(255), allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }

  /* ── 2. inventory_items additions ─────────────────────────────────────── */
  await addColumnIfMissing(queryInterface, "inventory_items", "category_id", {
    type: DataTypes.INTEGER,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "inventory_items", "expires_at", {
    type: DataTypes.DATEONLY,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "inventory_items", "notes", {
    type: DataTypes.STRING(400),
    allowNull: true,
  });
  await addForeignKeyIfMissing(
    queryInterface,
    "inventory_items",
    "inventory_items_category_id_foreign",
    {
      fields: ["category_id"],
      references: { table: "inventory_categories", field: "id" },
    }
  );
  if (
    (await tableExists(queryInterface, "inventory_items")) &&
    !(await indexExists(queryInterface, "inventory_items", "inventory_items_category_id"))
  ) {
    await queryInterface.addIndex("inventory_items", ["category_id"], {
      name: "inventory_items_category_id",
    });
  }

  /* ── 3. stock_movements additions ─────────────────────────────────────── */
  if (await tableExists(queryInterface, "stock_movements")) {
    await addColumnIfMissing(queryInterface, "stock_movements", "supplier_id", {
      type: DataTypes.INTEGER,
      allowNull: true,
    });
    await addForeignKeyIfMissing(
      queryInterface,
      "stock_movements",
      "stock_movements_supplier_id_foreign",
      {
        fields: ["supplier_id"],
        references: { table: "suppliers", field: "id" },
      }
    );

    const description = await queryInterface.describeTable("stock_movements");
    const type = String(description.type?.type || "");
    if (!type.includes("'issue'")) {
      await q(queryInterface).query(
        "ALTER TABLE `stock_movements` MODIFY `type` " +
          "ENUM('receive','issue','adjustment','waste','sale','restore','count') NOT NULL"
      );
    }

    if (!(await indexExists(queryInterface, "stock_movements", "stock_movements_reference"))) {
      await queryInterface.addIndex(
        "stock_movements",
        ["reference_type", "reference_id", "type"],
        { name: "stock_movements_reference" }
      );
    }
    if (!(await indexExists(queryInterface, "stock_movements", "stock_movements_item_created"))) {
      await queryInterface.addIndex(
        "stock_movements",
        ["inventory_item_id", "created_at"],
        { name: "stock_movements_item_created" }
      );
    }
  }

  /* ── 4. settings used by the inventory module ─────────────────────────── */
  if (await tableExists(queryInterface, "settings")) {
    await q(queryInterface).query(
      "INSERT IGNORE INTO `settings` (`key`, `value`, `group`, `label`, `type`, `created_at`, `updated_at`) VALUES " +
        "('inventory_allow_negative', '0', 'inventory', 'Allow sales to drive stock below zero', 'boolean', NOW(), NOW()), " +
        "('inventory_expiry_warning_days', '7', 'inventory', 'Days before expiry shown as a warning', 'number', NOW(), NOW())"
    );
  }
}

export async function down({ queryInterface }) {
  if (await tableExists(queryInterface, "stock_movements")) {
    for (const index of [
      "stock_movements_reference",
      "stock_movements_item_created",
    ]) {
      if (await indexExists(queryInterface, "stock_movements", index)) {
        await queryInterface.removeIndex("stock_movements", index);
      }
    }
    const rows = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM `stock_movements`",
      { type: "SELECT" }
    );
    if (Number(rows[0]?.total || 0) > 0) {
      throw new Error(
        "Refusing to roll back 006 while stock movements exist; export the ledger first."
      );
    }
    for (const [column, constraint] of [
      ["supplier_id", "stock_movements_supplier_id_foreign"],
    ]) {
      if (await columnExists(queryInterface, "stock_movements", column)) {
        const exists = await q(queryInterface).query(
          "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
            "WHERE constraint_schema = DATABASE() AND table_name = 'stock_movements' " +
            "AND constraint_name = ?",
          { replacements: [constraint], type: "SELECT" }
        );
        if (Number(exists[0]?.total || 0) > 0) {
          await queryInterface.removeConstraint("stock_movements", constraint);
        }
        await queryInterface.removeColumn("stock_movements", column);
      }
    }
  }

  if (await columnExists(queryInterface, "inventory_items", "category_id")) {
    const exists = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
        "WHERE constraint_schema = DATABASE() AND table_name = 'inventory_items' " +
        "AND constraint_name = 'inventory_items_category_id_foreign'",
      { type: "SELECT" }
    );
    if (Number(exists[0]?.total || 0) > 0) {
      await queryInterface.removeConstraint(
        "inventory_items",
        "inventory_items_category_id_foreign"
      );
    }
  }
  for (const column of ["category_id", "expires_at", "notes"]) {
    if (await columnExists(queryInterface, "inventory_items", column)) {
      await queryInterface.removeColumn("inventory_items", column);
    }
  }
  if (await tableExists(queryInterface, "inventory_categories")) {
    await queryInterface.dropTable("inventory_categories");
  }
}
