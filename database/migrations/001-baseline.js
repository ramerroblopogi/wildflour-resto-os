/**
 * 001 — Baseline.
 *
 * The database in this installation already contained the restaurant schema
 * (roles, users, employees, menu, inventory, POS, reservations, audit).
 * This migration does not create or drop anything: it verifies that the
 * expected prerequisites are present, then records the baseline so that
 * every later change is versioned.
 */
const REQUIRED_TABLES = [
  "roles",
  "role_permissions",
  "users",
  "employees",
  "departments",
  "positions",
  "audit_logs",
  "settings",
];

function normalizeTableNames(tables) {
  return new Set(
    tables.map((table) =>
      typeof table === "string"
        ? table.toLowerCase()
        : String(table.table_name || table.TABLE_NAME || "").toLowerCase()
    )
  );
}

export async function up({ queryInterface }) {
  const tables = normalizeTableNames(await queryInterface.showAllTables());
  const missing = REQUIRED_TABLES.filter((table) => !tables.has(table));

  if (missing.length) {
    throw new Error(
      `Baseline prerequisites missing: ${missing.join(", ")}. ` +
        "Restore database/backups and apply database/schema/baseline.sql before migrating."
    );
  }
}

export async function down() {
  // The baseline represents pre-existing data; rolling it back is a no-op.
}
