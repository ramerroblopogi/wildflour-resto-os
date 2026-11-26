/**
 * 012 — Explicit recipe yield, waste and unit conversion (additive only).
 *
 * Today `recipes.quantity` is the amount consumed per sale, in the inventory
 * item's own unit. That is unambiguous but cannot express a batch recipe
 * ("one batch = 12 loaves, 20 kg flour"). Guessing that conversion would change
 * POS stock deduction, which this preparation task must not do.
 *
 * So this migration adds the fields WITHOUT changing existing semantics:
 *
 *   recipes.yield_portions   NULL = legacy behaviour (quantity is per sale)
 *   recipes.yield_unit       free text, e.g. 'loaf', 'portion'
 *   recipes.waste_pct        NULL = no waste factor applied
 *   recipes.approved_by      named chef/operations approver
 *
 *   ingredient_units         per-item unit conversions, e.g. 1 'pack' = 25 'kg'
 *     UNIQUE (inventory_item_id, unit)
 *
 * Nothing here is read by posService, inventoryService, the POS views or any
 * report. `recipeDeductionFactor()` in services/importService.js documents the
 * only intended consumer and is deliberately not wired into POS.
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

async function addColumnIfMissing(queryInterface, table, column, definition) {
  if (!(await tableExists(queryInterface, table))) return;
  const description = await queryInterface.describeTable(table);
  if (description[column]) return;
  // TiDB cannot add a column and a foreign key on it in one ALTER (Error 1072),
  // so the constraint is a separate statement. MySQL accepts both forms.
  const { references, onDelete, onUpdate, ...columnDefinition } = definition;
  await queryInterface.addColumn(table, column, columnDefinition);
  if (!references) return;
  const name = `${table}_${column}_foreign_idx`;
  const [existing] = await queryInterface.sequelize.query(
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

export async function up({ queryInterface, DataTypes }) {
  await addColumnIfMissing(queryInterface, "recipes", "yield_portions", {
    type: DataTypes.DECIMAL(12, 3),
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "recipes", "yield_unit", {
    type: DataTypes.STRING(20),
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "recipes", "waste_pct", {
    type: DataTypes.DECIMAL(5, 2),
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "recipes", "approved_by", {
    type: DataTypes.STRING(120),
    allowNull: true,
  });

  if (!(await tableExists(queryInterface, "ingredient_units"))) {
    await queryInterface.createTable("ingredient_units", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      inventory_item_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "inventory_items", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      unit: {
        type: DataTypes.ENUM("g", "kg", "ml", "l", "pc", "pack", "bottle", "slice"),
        allowNull: false,
      },
      factor_to_base: { type: DataTypes.DECIMAL(12, 4), allowNull: false },
      source_document_ref: { type: DataTypes.STRING(255), allowNull: true },
      verified_by: { type: DataTypes.STRING(120), allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });

    await queryInterface.addIndex(
      "ingredient_units",
      ["inventory_item_id", "unit"],
      { unique: true, name: "ingredient_units_item_unit" }
    );
  }
}

export async function down({ queryInterface }) {
  if (await tableExists(queryInterface, "ingredient_units")) {
    const [rows] = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM `ingredient_units`",
      { type: "SELECT" }
    );
    if (Number(rows[0]?.total || 0) > 0) {
      throw new Error("Refusing to drop `ingredient_units` while rows exist.");
    }
    await queryInterface.dropTable("ingredient_units");
  }

  if (await tableExists(queryInterface, "recipes")) {
    const description = await queryInterface.describeTable("recipes");
    if (description.yield_portions || description.waste_pct) {
      const [rows] = await q(queryInterface).query(
        "SELECT COUNT(*) AS total FROM `recipes` " +
          "WHERE yield_portions IS NOT NULL OR waste_pct IS NOT NULL",
        { type: "SELECT" }
      );
      if (Number(rows[0]?.total || 0) > 0) {
        throw new Error(
          "Refusing to roll back 012 while recipe yields or waste factors exist."
        );
      }
    }
    for (const column of ["approved_by", "waste_pct", "yield_unit", "yield_portions"]) {
      if (description[column]) {
        await queryInterface.removeColumn("recipes", column);
      }
    }
  }
}
