import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Sequelize, DataTypes } from "sequelize";
import { sequelize } from "../models/db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, "migrations");
const LEDGER_TABLE = "schema_migrations";

async function ensureLedger() {
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`${LEDGER_TABLE}\` (
      \`name\` VARCHAR(255) NOT NULL,
      \`batch\` INT NOT NULL DEFAULT 1,
      \`applied_at\` DATETIME NOT NULL,
      PRIMARY KEY (\`name\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function migrationFiles() {
  const entries = await fs.readdir(MIGRATIONS_DIR);
  return entries
    .filter((file) => file.endsWith(".js"))
    .sort((a, b) => a.localeCompare(b))
    .map((file) => ({
      name: file,
      absolutePath: path.join(MIGRATIONS_DIR, file),
    }));
}

async function appliedMigrations() {
  const [rows] = await sequelize.query(
    `SELECT name, batch, applied_at FROM \`${LEDGER_TABLE}\` ORDER BY name`
  );
  return rows;
}

function migrationContext() {
  return {
    sequelize,
    Sequelize,
    DataTypes,
    queryInterface: sequelize.getQueryInterface(),
  };
}

/**
 * Applies pending migrations in filename order.
 * MySQL DDL auto-commits, so each migration must be written to be
 * re-runnable/idempotent (check before ALTER/CREATE).
 */
export async function migrateUp() {
  await ensureLedger();
  const files = await migrationFiles();
  const applied = new Set((await appliedMigrations()).map((row) => row.name));
  const pending = files.filter((file) => !applied.has(file.name));

  if (!pending.length) {
    return { applied: [], skipped: files.length, batch: null };
  }

  const [[{ nextBatch }]] = await sequelize.query(
    `SELECT COALESCE(MAX(batch), 0) + 1 AS nextBatch FROM \`${LEDGER_TABLE}\``
  );

  const appliedNow = [];

  for (const file of pending) {
    const module = await import(
      `${pathToFileURL(file.absolutePath).href}?t=${Date.now()}`
    );
    if (typeof module.up !== "function") {
      throw new Error(`Migration ${file.name} does not export an up() function`);
    }
    console.log(`[migrate] applying ${file.name}`);
    await module.up(migrationContext());
    await sequelize.query(
      `INSERT INTO \`${LEDGER_TABLE}\` (name, batch, applied_at) VALUES (?, ?, NOW())`,
      { replacements: [file.name, nextBatch] }
    );
    appliedNow.push(file.name);
  }

  return {
    applied: appliedNow,
    skipped: files.length - appliedNow.length,
    batch: nextBatch,
  };
}

export async function migrateDown(steps = 1) {
  await ensureLedger();
  const applied = await appliedMigrations();
  if (!applied.length) return { rolledBack: [] };

  const targets = applied.slice(-Math.max(1, steps)).reverse();
  const rolledBack = [];

  for (const target of targets) {
    const module = await import(
      `${pathToFileURL(path.join(MIGRATIONS_DIR, target.name)).href}?t=${Date.now()}`
    );
    if (typeof module.down !== "function") {
      throw new Error(`Migration ${target.name} has no down() implementation`);
    }
    console.log(`[migrate] rolling back ${target.name}`);
    await module.down(migrationContext());
    await sequelize.query(
      `DELETE FROM \`${LEDGER_TABLE}\` WHERE name = ?`,
      { replacements: [target.name] }
    );
    rolledBack.push(target.name);
  }

  return { rolledBack };
}

export async function migrationStatus() {
  await ensureLedger();
  const files = await migrationFiles();
  const applied = await appliedMigrations();
  const appliedNames = new Set(applied.map((row) => row.name));

  return {
    applied,
    pending: files.filter((file) => !appliedNames.has(file.name)).map((file) => file.name),
    total: files.length,
  };
}
