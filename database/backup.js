/**
 * Portable logical backup — schema + data as SQL.
 *
 * Usage:
 *   npm run db:backup                         # development DB from .env
 *   DB_NAME=wildflour_restaurant_test npm run db:backup
 *   DB_NAME=... DB_HOST=... DB_USER=... DB_PASSWORD=... npm run db:backup
 *
 * Writes backups/<database>-<UTC timestamp>.sql plus a .sha256 file.
 * It only reads; it never drops, truncates or writes to the database.
 */
import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import mysql from "mysql2/promise";

const database = process.env.DB_NAME || "wildflour_restaurant";
const host = process.env.DB_HOST || "127.0.0.1";
const port = Number(process.env.DB_PORT || 3306);
const user = process.env.DB_USER || "root";
const password = process.env.DB_PASSWORD || "";

const outDir = path.join(process.cwd(), "backups");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const baseName = `${database}-${stamp}`;
const sqlPath = path.join(outDir, baseName + ".sql");

function chunk(rows, size) {
  const output = [];
  for (let index = 0; index < rows.length; index += size) {
    output.push(rows.slice(index, index + size));
  }
  return output;
}

const connection = await mysql.createConnection({ host, port, user, password, database });
let written = 0;

try {
  await fs.mkdir(outDir, { recursive: true });

  const [[versionRow]] = await connection.query("SELECT VERSION() AS version");
  const [tables] = await connection.query(
    "SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'"
  );
  const names = tables.map((row) => Object.values(row)[0]);

  const handle = await fs.open(sqlPath, "w");
  try {
    await handle.write(
      `-- Wildflour Resto OS logical backup\n` +
        `-- Database: ${database}\n` +
        `-- Server: MySQL ${versionRow.version}\n` +
        `-- Created (UTC): ${new Date().toISOString()}\n` +
        `-- Restore: mysql -u <user> -p <database> < ${baseName}.sql\n\n` +
        `SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\nSET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\n\n`
    );

    for (const table of names) {
      const [[createRow]] = await connection.query(`SHOW CREATE TABLE \`${table}\``);
      const createSql = createRow["Create Table"];
      await handle.write(`-- ── ${table} ────────────────────────────────────────────\n`);
      await handle.write(`DROP TABLE IF EXISTS \`${table}\`;\n${createSql};\n\n`);

      const [rows] = await connection.query(`SELECT * FROM \`${table}\``);
      if (!rows.length) {
        await handle.write(`-- (no rows)\n\n`);
        continue;
      }

      const columns = Object.keys(rows[0]);
      const columnSql = columns.map((column) => `\`${column}\``).join(", ");

      for (const batch of chunk(rows, 100)) {
        const values = batch
          .map(
            (row) =>
              "(" +
              columns
                .map((column) => connection.escape(row[column]))
                .join(", ") +
              ")"
          )
          .join(",\n");
        await handle.write(
          `INSERT INTO \`${table}\` (${columnSql}) VALUES\n${values};\n`
        );
      }
      await handle.write("\n");
      written += rows.length;
    }

    await handle.write(`SET FOREIGN_KEY_CHECKS = 1;\n`);
  } finally {
    await handle.close();
  }

  const bytes = await fs.readFile(sqlPath);
  const digest = crypto.createHash("sha256").update(bytes).digest("hex");
  await fs.writeFile(sqlPath + ".sha256", `${digest}  ${baseName}.sql\n`);

  console.log(`[backup] ${names.length} table(s), ${written} row(s)`);
  console.log(`[backup] ${sqlPath}`);
  console.log(`[backup] sha256 ${digest}`);
} finally {
  await connection.end();
}
