/**
 * 008 — Import provenance (additive only).
 *
 * Authentic business data is useless if nobody can tell where a value came
 * from. The baseline tables have no place to record that, so this migration
 * adds six nullable provenance columns to the four tables an import can write:
 *
 *   source_url            the exact page/document the value was read from
 *   source_classification VERIFIED_OFFICIAL | VERIFIED_INTERNAL | HISTORICAL |
 *                         THIRD_PARTY | NEEDS_VERIFICATION
 *   source_document_ref   filename / invoice / count-sheet reference
 *   verified_by           named person who confirmed the value
 *   date_recorded         the date the value was recorded (YYYY-MM-DD)
 *   verification_status   mirrors source_classification for query convenience
 *
 * Every column is NULLable and nothing is backfilled, so existing rows and
 * every current query behave exactly as before. No row is created, updated or
 * deleted here, and no code path reads these columns yet except the importer.
 *
 * MySQL DDL auto-commits, so each step is checked first and re-runnable.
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

async function describe(queryInterface, table) {
  if (!(await tableExists(queryInterface, table))) return null;
  return queryInterface.describeTable(table);
}

async function addColumnIfMissing(queryInterface, table, column, definition) {
  const description = await describe(queryInterface, table);
  if (!description) return false;
  if (description[column]) return false;
  await queryInterface.addColumn(table, column, definition);
  return true;
}

const TABLES = ["menu_items", "inventory_items", "suppliers", "recipes"];

const COLUMNS = [
  ["source_url", { type: "STRING(255)", allowNull: true }],
  ["source_classification", { type: "STRING(30)", allowNull: true }],
  ["source_document_ref", { type: "STRING(255)", allowNull: true }],
  ["verified_by", { type: "STRING(120)", allowNull: true }],
  ["date_recorded", { type: "DATEONLY", allowNull: true }],
  ["verification_status", { type: "STRING(30)", allowNull: true }],
];

export async function up({ queryInterface, DataTypes }) {
  for (const table of TABLES) {
    if (!(await tableExists(queryInterface, table))) continue;

    for (const [column, definition] of COLUMNS) {
      await addColumnIfMissing(queryInterface, table, column, {
        type: definition.type.startsWith("STRING")
          ? DataTypes.STRING(Number(definition.type.slice(7, -1)))
          : DataTypes.DATEONLY,
        allowNull: true,
      });
    }

    // Import/report screens filter on provenance; keep that cheap.
    const [indexes] = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM information_schema.statistics " +
        "WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?",
      { replacements: [table, `${table}_verification_status`] }
    );
    if (Number(indexes[0]?.total || 0) === 0) {
      await queryInterface.addIndex(table, ["verification_status"], {
        name: `${table}_verification_status`,
      });
    }
  }
}

export async function down({ queryInterface }) {
  for (const table of TABLES) {
    const description = await describe(queryInterface, table);
    if (!description) continue;

    if (description.verification_status) {
      const [rows] = await q(queryInterface).query(
        `SELECT COUNT(*) AS total FROM \`${table}\` WHERE verification_status IS NOT NULL`,
        { type: "SELECT" }
      );
      if (Number(rows[0]?.total || 0) > 0) {
        throw new Error(
          `Refusing to roll back 008 while ${table} rows carry provenance; export them first.`
        );
      }
    }

    const [indexes] = await q(queryInterface).query(
      "SELECT COUNT(*) AS total FROM information_schema.statistics " +
        "WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?",
      { replacements: [table, `${table}_verification_status`] }
    );
    if (Number(indexes[0]?.total || 0) > 0) {
      await queryInterface.removeIndex(table, `${table}_verification_status`);
    }

    for (const [column] of COLUMNS.slice().reverse()) {
      if (description[column]) {
        await queryInterface.removeColumn(table, column);
      }
    }
  }
}
