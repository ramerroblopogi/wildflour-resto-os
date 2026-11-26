/**
 * Database bootstrap for a brand-new deployment (Render, a fresh Hostinger
 * database, CI, ...).
 *
 * Migration 001 verifies the pre-existing restaurant schema instead of creating
 * it, because this project started from a dump. On an empty database the
 * baseline dump (database/schema/baseline.sql) has to be loaded first, so this
 * script:
 *
 *   1. loads the baseline ONLY when no core table exists,
 *   2. applies pending migrations (001–007, tracked in schema_migrations),
 *   3. seeds the five roles, their permissions and the first administrator.
 *
 * Every step is safe to repeat: an existing database skips the baseline, already
 * applied migrations are skipped, and the seed never overwrites an existing
 * password or permission matrix. It never drops or truncates anything.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mysql from "mysql2/promise";
import config from "../config/env.js";
import { sequelize, dialectOptions } from "../models/db.js";
import { migrateUp, migrationStatus } from "./runner.js";
import { seedDatabase } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = path.join(__dirname, "schema", "baseline.sql");

const CORE_TABLES = [
  "roles",
  "role_permissions",
  "users",
  "employees",
  "departments",
  "positions",
  "audit_logs",
  "settings",
];

async function existingCoreTables() {
  const placeholders = CORE_TABLES.map(() => "?").join(", ");
  const [rows] = await sequelize.query(
    `SELECT table_name AS name
       FROM information_schema.tables
      WHERE table_schema = ?
        AND table_name IN (${placeholders})`,
    { replacements: [config.db.name, ...CORE_TABLES] }
  );
  return rows.map((row) => String(row.name ?? row.TABLE_NAME).toLowerCase());
}

async function applyBaseline() {
  const sql = await fs.readFile(BASELINE_PATH, "utf8");
  // A dedicated connection: Sequelize's pool does not allow multiple statements.
  const connection = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.name,
    multipleStatements: true,
    ...dialectOptions,
  });
  try {
    await connection.query(sql);
  } finally {
    await connection.end();
  }
}

export async function bootstrapDatabase({ log = console.log } = {}) {
  const found = await existingCoreTables();

  if (found.length === 0) {
    log("[bootstrap] empty database: loading database/schema/baseline.sql");
    await applyBaseline();
  } else if (found.length < CORE_TABLES.length) {
    throw new Error(
      `Baseline looks incomplete (${found.length}/${CORE_TABLES.length} core tables present). ` +
        "Refusing to modify a partially provisioned database; restore it from a backup instead."
    );
  } else {
    log("[bootstrap] existing schema detected: baseline load skipped");
  }

  const migration = await migrateUp();
  log(
    migration.applied.length
      ? `[bootstrap] applied ${migration.applied.length} migration(s): ${migration.applied.join(", ")}`
      : "[bootstrap] schema already up to date"
  );

  const seed = await seedDatabase();
  log(
    `[bootstrap] roles created: ${seed.rolesCreated}, permissions created: ${seed.permissionsCreated}` +
      (seed.admin ? `, administrator ${seed.admin.email}: ${seed.admin.action}` : "")
  );
  if (seed.generatedPassword) {
    log(`[bootstrap] generated administrator password (shown once): ${seed.generatedPassword}`);
  }

  const status = await migrationStatus();
  log(`[bootstrap] ${status.total} migration(s), ${status.pending.length} pending`);
  if (status.pending.length) {
    throw new Error(`Migrations still pending after bootstrap: ${status.pending.join(", ")}`);
  }

  return { applied: migration.applied, seed, status };
}

const isCli =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  bootstrapDatabase()
    .then(() => console.log("[bootstrap] done"))
    .catch((error) => {
      console.error(`[bootstrap] failed: ${error.message}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await sequelize.close();
    });
}

export default bootstrapDatabase;
