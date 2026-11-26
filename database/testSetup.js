/**
 * Rebuilds the disposable test database only.
 * Guard rails: the target name MUST end with `_test` and must differ from
 * the configured development database.
 */
import "dotenv/config";
import fs from "node:fs/promises";

const testName = process.env.DB_TEST_NAME || "wildflour_restaurant_test";
const devName = process.env.DB_NAME || "wildflour_restaurant";

if (!/^[A-Za-z0-9_]+_test$/.test(testName)) {
  throw new Error(`Refusing to rebuild "${testName}": test database names must end with _test.`);
}
if (testName === devName) {
  throw new Error("Refusing to rebuild the development database.");
}

process.env.NODE_ENV = "test";
process.env.DB_NAME = testName;

const mysql = (await import("mysql2/promise")).default;

const connection = await mysql.createConnection({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  multipleStatements: true,
});

try {
  console.log(`[test-db] rebuilding ${testName}`);
  await connection.query(`DROP DATABASE IF EXISTS \`${testName}\``);
  await connection.query(
    `CREATE DATABASE \`${testName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await connection.query(`USE \`${testName}\``);

  const baseline = await fs.readFile(
    new URL("./schema/baseline.sql", import.meta.url),
    "utf8"
  );
  await connection.query(baseline);
  console.log("[test-db] baseline schema applied");
} finally {
  await connection.end();
}

const { migrateUp } = await import("./runner.js");
const migrateResult = await migrateUp();
console.log(`[test-db] migrations applied: ${migrateResult.applied.length}`);

const { seedDatabase } = await import("./seed.js");
const summary = await seedDatabase();
console.log(
  `[test-db] seeded roles: ${summary.rolesCreated}, permissions: ${summary.permissionsCreated}`
);

const { sequelize } = await import("../models/index.js");
await sequelize.close();
console.log("[test-db] ready");
