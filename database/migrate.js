import { pathToFileURL } from "node:url";
import { sequelize } from "../models/db.js";
import { migrateUp, migrateDown, migrationStatus } from "./runner.js";

const args = process.argv.slice(2);
const wantsStatus = args.includes("--status");
const wantsDown = args.includes("--down");
const stepsArg = args.find((arg) => arg.startsWith("--steps="));
const steps = stepsArg ? Number.parseInt(stepsArg.split("=")[1], 10) : 1;

async function main() {
  console.log(`[db] target database: ${sequelize.config.database}`);

  if (wantsStatus) {
    const status = await migrationStatus();
    console.log(`[db] ${status.total} migration(s), ${status.applied.length} applied`);
    for (const row of status.applied) {
      console.log(`  ✔ ${row.name} (batch ${row.batch}, ${row.applied_at})`);
    }
    for (const name of status.pending) {
      console.log(`  · pending: ${name}`);
    }
    return;
  }

  if (wantsDown) {
    const result = await migrateDown(Number.isFinite(steps) ? steps : 1);
    console.log(
      result.rolledBack.length
        ? `[db] rolled back: ${result.rolledBack.join(", ")}`
        : "[db] nothing to roll back"
    );
    return;
  }

  const result = await migrateUp();
  if (!result.applied.length) {
    console.log(`[db] up to date (${result.skipped} migration(s) already applied)`);
  } else {
    console.log(
      `[db] batch ${result.batch}: applied ${result.applied.length} migration(s)`
    );
  }
}

const isCli =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  main()
    .catch((error) => {
      console.error(`[db] migration failed: ${error.message}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await sequelize.close();
    });
}

export { main };
