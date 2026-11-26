/**
 * 013 — Durable import batches.
 *
 * Every applied import gets one row here, inside the same transaction as the
 * rows it wrote, so the audit trail survives even if the process dies right
 * after commit. `sha256` fingerprints the exact uploaded bytes, which is what
 * makes "the same file was imported twice" provable rather than assumed.
 *
 * Row-level rejections are NOT stored: they are recomputed from the file on
 * demand and downloaded as CSV. Keeping them would mean storing invalid data
 * (including personal or commercial values) that never entered the business
 * tables, which is a liability with no benefit.
 *
 * Nothing here is read by existing code; only the importer writes and lists it.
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
  if (await tableExists(queryInterface, "import_batches")) return;

  await queryInterface.createTable("import_batches", {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    template: { type: DataTypes.STRING(40), allowNull: false },
    filename: { type: DataTypes.STRING(255), allowNull: true },
    sha256: { type: DataTypes.STRING(64), allowNull: false },
    mode: {
      type: DataTypes.ENUM("dry_run", "apply"),
      allowNull: false,
      defaultValue: "dry_run",
    },
    total_rows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    inserted: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    updated: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    unchanged: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    skipped: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    rejected: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    status: {
      type: DataTypes.ENUM("preview", "applied", "failed"),
      allowNull: false,
      defaultValue: "preview",
    },
    applied_by: { type: DataTypes.INTEGER, allowNull: true },
    error_message: { type: DataTypes.STRING(400), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex("import_batches", ["created_at"], {
    name: "import_batches_created_at",
  });
  await queryInterface.addIndex("import_batches", ["template", "sha256"], {
    name: "import_batches_template_sha",
  });
}

export async function down({ queryInterface }) {
  if (!(await tableExists(queryInterface, "import_batches"))) return;

  const [rows] = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM `import_batches`",
    { type: "SELECT" }
  );
  if (Number(rows[0]?.total || 0) > 0) {
    throw new Error(
      "Refusing to drop `import_batches`: it is the import audit trail."
    );
  }
  await queryInterface.dropTable("import_batches");
}
