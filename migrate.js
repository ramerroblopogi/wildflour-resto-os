/**
 * DEPRECATED ENTRY POINT.
 *
 * The original scaffold script ran `sequelize.sync({ force: true })`, which
 * drops every table. That behaviour has been removed permanently.
 *
 * Use:
 *   npm run db:migrate     apply pending migrations
 *   npm run db:status      show applied/pending migrations
 *   npm run db:rollback    roll back the last migration
 */
import { main } from "./database/migrate.js";
import { sequelize } from "./models/db.js";

console.warn(
  "⚠️  migrate.js is deprecated and no longer drops tables. Delegating to the safe migration runner."
);

try {
  await main();
} catch (error) {
  console.error(`[db] migration failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
