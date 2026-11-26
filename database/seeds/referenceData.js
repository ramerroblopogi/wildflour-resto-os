/**
 * Staging reference-data seed — departments, positions and settings only.
 *
 * These are the verified business-reference records a fresh database needs
 * before anyone can create an employee or use the POS: the four departments,
 * the thirteen positions that belong to them, and the application/branch
 * configuration. Nothing here is invented: every row was read back from the
 * development database and transcribed verbatim.
 *
 * What it deliberately does NOT contain:
 *   users, employees, passwords, menu items, inventory, suppliers, tables,
 *   orders, reservations, payments, shifts, attendance, leave, or any record
 *   flagged `is_sample_data = 1`.
 *
 * Idempotency
 * -----------
 * Each table has a natural unique key:
 *   departments → `name`                      (UNIQUE KEY `name`)
 *   positions   → (`department_id`, `title`)   (UNIQUE KEY positions_department_id_title)
 *   settings    → `key`                        (UNIQUE KEY `key`)
 * A row is looked up by its key before writing: missing rows are inserted,
 * differing rows are updated, identical rows are left untouched. Running the
 * script any number of times therefore converges on the same 4 / 13 / 34 rows
 * and never creates a duplicate.
 *
 * Position → department is resolved by department NAME at run time, so the
 * script works on a database where auto-increment ids differ from development.
 * Ids are never hard-coded.
 *
 * Usage
 * -----
 *   DB_NAME=wildflour_staging DB_HOST=... DB_PORT=4000 DB_USER=... \
 *   DB_PASSWORD=... DB_SSL=true npm run db:seed:reference
 *
 *   npm run db:seed:reference -- --dry-run       # report only, writes nothing
 *   npm run db:seed:reference -- --insert-only   # never overwrite existing values
 *
 * The target database, host and port are printed first. `NODE_ENV=production`
 * is refused unless `--allow-production` is passed explicitly.
 */
import "dotenv/config";
import { pathToFileURL } from "node:url";
import mysql from "mysql2/promise";
import config from "../../config/env.js";
import { dialectOptions } from "../../models/db.js";

/** Verified from the development database: 4 rows. */
export const DEPARTMENTS = [
  { name: "Front of House", description: "Service floor, hosting and cashiering" },
  { name: "Kitchen", description: "Hot line and savoury production" },
  { name: "Bakery", description: "Bread, viennoiserie and pastry" },
  { name: "Administration", description: "HR, inventory and back-office support" },
];

/** Verified from the development database: 13 rows, keyed by department name. */
export const POSITIONS = [
  { department: "Front of House", title: "Restaurant Manager", description: null },
  { department: "Front of House", title: "Host", description: null },
  { department: "Front of House", title: "Server", description: null },
  { department: "Front of House", title: "Cashier", description: null },
  { department: "Front of House", title: "Barista", description: null },
  { department: "Kitchen", title: "Head Chef", description: null },
  { department: "Kitchen", title: "Line Cook", description: null },
  { department: "Kitchen", title: "Prep Cook", description: null },
  { department: "Bakery", title: "Pastry Chef", description: null },
  { department: "Bakery", title: "Baker", description: null },
  { department: "Administration", title: "Inventory Officer", description: null },
  { department: "Administration", title: "HR Officer", description: null },
  { department: "Administration", title: "Accounting Staff", description: null },
];

/** Verified from the development database: 34 rows, keyed by setting `key`. */
export const SETTINGS = [
  { key: "restaurant_name", value: "Wildflour Café + Bakery", group: "brand", label: "Restaurant name", type: "text" },
  { key: "branch_name", value: "BGC, Taguig", group: "brand", label: "Branch", type: "text" },
  { key: "branch_address", value: "G/F Six/NEO, 4th Avenue corner 26th Street, Bonifacio Global City, Taguig", group: "brand", label: "Branch address", type: "textarea" },
  { key: "branch_phone", value: "8856 7600", group: "brand", label: "Branch telephone", type: "text" },
  { key: "currency", value: "PHP", group: "brand", label: "Currency", type: "text" },
  { key: "timezone", value: "Asia/Manila", group: "brand", label: "Timezone", type: "text" },
  { key: "tax_rate", value: "12", group: "pos", label: "Tax / VAT rate (%)", type: "number" },
  { key: "service_charge_rate", value: "0", group: "pos", label: "Service charge (%)", type: "number" },
  { key: "senior_discount_rate", value: "20", group: "pos", label: "Senior citizen discount (%)", type: "number" },
  { key: "pwd_discount_rate", value: "20", group: "pos", label: "PWD discount (%)", type: "number" },
  { key: "low_stock_alert", value: "true", group: "inventory", label: "Show low-stock alerts", type: "boolean" },
  { key: "reservation_slot_minutes", value: "90", group: "reservations", label: "Default reservation length (minutes)", type: "number" },
  { key: "reservation_max_party", value: "20", group: "reservations", label: "Maximum online party size", type: "number" },
  { key: "reservation_lead_minutes", value: "30", group: "reservations", label: "Minimum lead time (minutes)", type: "number" },
  { key: "opening_time", value: "07:00", group: "reservations", label: "Opening time", type: "time" },
  { key: "closing_time", value: "22:00", group: "reservations", label: "Closing time", type: "time" },
  { key: "integration_status", value: "unavailable", group: "integrations", label: "External integration status", type: "text" },
  {
    key: "integration_note",
    value:
      "Standalone system. No connection to Wildflour's private reservation, POS, inventory or HR systems. Payment methods other than cash are recorded manually and are not processed online.",
    group: "integrations",
    label: "Integration note",
    type: "textarea",
  },
  { key: "reservation_buffer_minutes", value: "15", group: "reservations", label: "Buffer between reservations (minutes)", type: "number" },
  { key: "reservation_block_pending", value: "true", group: "reservations", label: "Pending requests block tables", type: "boolean" },
  { key: "reservation_public_enabled", value: "true", group: "reservations", label: "Public booking enabled", type: "boolean" },
  { key: "reservation_public_rate_limit", value: "5", group: "reservations", label: "Public booking attempts per window", type: "number" },
  { key: "reservation_public_rate_window_minutes", value: "15", group: "reservations", label: "Public rate-limit window (minutes)", type: "number" },
  { key: "reservation_lookup_rate_limit", value: "10", group: "reservations", label: "Status lookups per window", type: "number" },
  { key: "hr_timezone", value: "Asia/Manila", group: "hr", label: "HR timezone for attendance and shifts", type: "text" },
  { key: "hr_work_start", value: "09:00", group: "hr", label: "Default work start when no shift is scheduled", type: "time" },
  { key: "hr_work_end", value: "18:00", group: "hr", label: "Default work end when no shift is scheduled", type: "time" },
  { key: "hr_grace_minutes", value: "5", group: "hr", label: "Grace period before a clock-in counts as late", type: "number" },
  { key: "hr_week_starts_on", value: "1", group: "hr", label: "First weekday (1 = Monday, 0 = Sunday)", type: "number" },
  { key: "hr_max_shift_minutes", value: "720", group: "hr", label: "Longest shift that may be scheduled", type: "number" },
  { key: "pos_terminal_id", value: "POS-1", group: "pos", label: "Terminal identifier used for cashier shifts", type: "text" },
  {
    key: "pos_receipt_footer",
    value: "Thank you for dining with Wildflour. This is an internal sales receipt, not an official BIR invoice.",
    group: "pos",
    label: "Printed at the bottom of every internal receipt",
    type: "textarea",
  },
  { key: "inventory_allow_negative", value: "0", group: "inventory", label: "Allow sales to drive stock below zero", type: "boolean" },
  { key: "inventory_expiry_warning_days", value: "7", group: "inventory", label: "Days before expiry shown as a warning", type: "number" },
];

/** Same order as sequelize's group ordering in the settings screen. */
const SETTINGS_COLUMNS = ["key", "value", "group", "label", "type"];

const options = {
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.name,
  ...dialectOptions,
};

const counts = () => ({ inserted: 0, updated: 0, unchanged: 0 });

/**
 * Dry runs roll back, so a department they "inserted" has no id afterwards.
 * Positions that depend on it are known to be inserts, so no lookup is needed.
 */
const DRY_INSERTED = Symbol("dry-inserted");

/**
 * Applies one reference row.
 * `keyWhere` is the natural unique key; `values` are the columns to refresh.
 */
async function applyRow(connection, { table, keyWhere, values, insertOnly, dryRun }) {
  const keyColumns = Object.keys(keyWhere);
  const whereSql = keyColumns.map((column) => `\`${column}\` = ?`).join(" AND ");
  const [existing] = await connection.query(
    `SELECT * FROM \`${table}\` WHERE ${whereSql} LIMIT 1`,
    Object.values(keyWhere)
  );

  const columns = Object.keys(values);
  const differs =
    !existing.length ||
    columns.some((column) => {
      const current = existing[0][column];
      const next = values[column];
      if (current === null && next === null) return false;
      if (current === null || next === null) return true;
      return String(current) !== String(next);
    });

  if (!existing.length) {
    if (!dryRun) {
      await connection.query(
        `INSERT INTO \`${table}\` (${columns.map((c) => `\`${c}\``).join(", ")}, created_at, updated_at)
         VALUES (${columns.map(() => "?").join(", ")}, NOW(), NOW())`,
        columns.map((column) => values[column])
      );
    }
    return "inserted";
  }

  if (!differs) return "unchanged";
  if (insertOnly) return "unchanged";

  if (!dryRun) {
    await connection.query(
      `UPDATE \`${table}\`
          SET ${columns.map((c) => `\`${c}\` = ?`).join(", ")}, updated_at = NOW()
        WHERE ${whereSql}
        LIMIT 1`,
      [...columns.map((column) => values[column]), ...Object.values(keyWhere)]
    );
  }
  return "updated";
}

export async function seedReferenceData({ dryRun = false, insertOnly = false, log = console.log } = {}) {
  const connection = await mysql.createConnection(options);
  const summary = {
    departments: counts(),
    positions: counts(),
    settings: counts(),
    total: counts(),
  };

  try {
    log(
      `[seed:reference] target ${config.db.host}:${config.db.port}/${config.db.name}` +
        `${config.db.ssl ? " (TLS)" : ""}${dryRun ? " — DRY RUN, nothing is written" : ""}`
    );

    await connection.beginTransaction();

    // Resolve department names to this database's own ids; ids are never assumed.
    const departmentIdByName = new Map(
      (await connection.query("SELECT id, name FROM departments"))[0].map((row) => [
        String(row.name),
        row.id,
      ])
    );

    for (const department of DEPARTMENTS) {
      const outcome = await applyRow(connection, {
        table: "departments",
        keyWhere: { name: department.name },
        values: { name: department.name, description: department.description },
        insertOnly,
        dryRun,
      });
      summary.departments[outcome] += 1;
      summary.total[outcome] += 1;
      if (dryRun && outcome === "inserted") {
        departmentIdByName.set(department.name, DRY_INSERTED);
      }
    }

    if (!dryRun) {
      const [departmentRows] = await connection.query("SELECT id, name FROM departments");
      for (const row of departmentRows) {
        departmentIdByName.set(String(row.name), row.id);
      }
    }

    for (const position of POSITIONS) {
      const departmentId = departmentIdByName.get(position.department);
      if (!departmentId) {
        throw new Error(
          `Department "${position.department}" is missing, so position "${position.title}" cannot be seeded.`
        );
      }
      if (departmentId === DRY_INSERTED) {
        // The parent department is itself a pending insert in this dry run.
        summary.positions.inserted += 1;
        summary.total.inserted += 1;
        continue;
      }
      const outcome = await applyRow(connection, {
        table: "positions",
        keyWhere: { department_id: departmentId, title: position.title },
        values: {
          department_id: departmentId,
          title: position.title,
          description: position.description,
        },
        insertOnly,
        dryRun,
      });
      summary.positions[outcome] += 1;
      summary.total[outcome] += 1;
    }

    for (const setting of SETTINGS) {
      const values = Object.fromEntries(
        SETTINGS_COLUMNS.map((column) => [column, setting[column]])
      );
      const outcome = await applyRow(connection, {
        table: "settings",
        keyWhere: { key: setting.key },
        values,
        insertOnly,
        dryRun,
      });
      summary.settings[outcome] += 1;
      summary.total[outcome] += 1;
    }

    if (dryRun) {
      await connection.rollback();
    } else {
      await connection.commit();
    }

    for (const table of ["departments", "positions", "settings"]) {
      const c = summary[table];
      log(
        `[seed:reference] ${table.padEnd(11)} inserted ${c.inserted}, updated ${c.updated}, unchanged ${c.unchanged}`
      );
    }
    log(
      `[seed:reference] total inserted ${summary.total.inserted}, updated ${summary.total.updated}, unchanged ${summary.total.unchanged}`
    );

    if (!dryRun) {
      const [rows] = await connection.query(
        "SELECT (SELECT COUNT(*) FROM departments) departments, " +
          "(SELECT COUNT(*) FROM positions) positions, " +
          "(SELECT COUNT(*) FROM settings) settings"
      );
      log(
        `[seed:reference] row counts now: departments ${rows[0].departments}, positions ${rows[0].positions}, settings ${rows[0].settings}`
      );
    }

    return summary;
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    await connection.end();
  }
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  const argv = new Set(process.argv.slice(2));
  const dryRun = argv.has("--dry-run");
  const insertOnly = argv.has("--insert-only");

  if (config.isProduction && !argv.has("--allow-production")) {
    console.error(
      "[seed:reference] refused: NODE_ENV=production. Re-run with --allow-production if this is intentional."
    );
    process.exitCode = 1;
  } else {
    seedReferenceData({ dryRun, insertOnly })
      .then(() => console.log("[seed:reference] done"))
      .catch((error) => {
        console.error(`[seed:reference] failed: ${error.message}`);
        process.exitCode = 1;
      });
  }
}

export default seedReferenceData;
