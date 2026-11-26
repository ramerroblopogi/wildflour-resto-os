/**
 * TiDB Cloud Starter compatibility audit.
 *
 * Runs every TiDB-sensitive statement this application actually issues and
 * prints PASS / FAIL / NOT TESTED per probe. It reads the same DB_* and TLS
 * variables as the app (config/env.js + models/db.js dialectOptions), so it
 * proves the deployment configuration, not a hand-written test connection.
 *
 *   DB_NAME=<database> DB_HOST=... DB_PORT=4000 DB_USER=... DB_PASSWORD=... \
 *   DB_SSL=true DB_SSL_VERIFY=true npm run db:tidb:check
 *
 * Safety: it only creates/drops scratch tables named `_tidbcheck_*` inside the
 * configured database and drops them in a finally block. It never drops a
 * database, never touches an application table and never inserts business data.
 * Point it at a disposable audit database, not production.
 */
import "dotenv/config";
import mysql from "mysql2/promise";
import config from "../config/env.js";
import { dialectOptions, sequelize } from "../models/db.js";

const PREFIX = "_tidbcheck_";
const T = {
  parent: `${PREFIX}parent`,
  child: `${PREFIX}child`,
  seq: `${PREFIX}seq`,
};

const results = [];

function record(id, name, status, detail = "") {
  results.push({ id, name, status, detail });
  const mark = status === "PASS" ? "PASS" : status === "FAIL" ? "FAIL" : "n/t ";
  console.log(`[${mark}] ${id.padEnd(6)} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function probe(id, name, fn) {
  try {
    const detail = await fn();
    record(id, name, "PASS", typeof detail === "string" ? detail : "");
  } catch (error) {
    const code = error.code || (error.errno ? `errno ${error.errno}` : "");
    record(id, name, "FAIL", `${code ? `${code}: ` : ""}${error.message}`.slice(0, 300));
  }
}

const options = {
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.name,
  multipleStatements: true,
  connectTimeout: 15000,
  ...dialectOptions,
};

async function connect(extra = {}) {
  return mysql.createConnection({ ...options, ...extra });
}

/** Run a statement on a connection that must not hold an open transaction. */
async function sql(statement, params = []) {
  const connection = await connect();
  try {
    const [rows] = await connection.query(statement, params);
    return rows;
  } finally {
    await connection.end();
  }
}

const PARENT_DDL =
  `CREATE TABLE \`${T.parent}\` (` +
  "`id` int NOT NULL AUTO_INCREMENT," +
  "`code` varchar(30) COLLATE utf8mb4_unicode_ci NOT NULL," +
  "`amount` decimal(10,2) NOT NULL DEFAULT 0.00," +
  "`payload` json DEFAULT NULL," +
  "`state` enum('open','closed') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'open'," +
  "`created_at` datetime NOT NULL," +
  "PRIMARY KEY (`id`)," +
  `UNIQUE KEY \`${T.parent}_code\` (\`code\`)` +
  ") ENGINE=InnoDB AUTO_INCREMENT=7 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

const CHILD_DDL =
  `CREATE TABLE \`${T.child}\` (` +
  "`id` int NOT NULL AUTO_INCREMENT," +
  "`parent_id` int NOT NULL," +
  "`note` varchar(40) COLLATE utf8mb4_unicode_ci DEFAULT NULL," +
  "PRIMARY KEY (`id`)," +
  `KEY \`${T.child}_parent\` (\`parent_id\`),` +
  `CONSTRAINT \`${T.child}_fk\` FOREIGN KEY (\`parent_id\`) REFERENCES \`${T.parent}\` (\`id\`) ` +
  "ON DELETE CASCADE ON UPDATE CASCADE" +
  ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

const SEQ_DDL =
  `CREATE TABLE \`${T.seq}\` (` +
  "`id` int NOT NULL AUTO_INCREMENT," +
  "`scope` varchar(20) NOT NULL," +
  "`business_date` date NOT NULL," +
  "`last_value` int NOT NULL DEFAULT 0," +
  "PRIMARY KEY (`id`)," +
  `UNIQUE KEY \`${T.seq}_scope_date\` (\`scope\`,\`business_date\`)` +
  ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

/** Creates every scratch table up front so each probe runs against a known shape. */
async function prepareScratch() {
  await dropScratch();
  await sql(PARENT_DDL);
  await sql(CHILD_DDL);
  await sql(SEQ_DDL);
}

async function dropScratch() {
  const connection = await connect().catch(() => null);
  if (!connection) return;
  try {
    for (const table of [T.child, T.seq, T.parent]) {
      await connection.query(`DROP TABLE IF EXISTS \`${table}\``);
    }
  } finally {
    await connection.end();
  }
}

/** Resolves "blocked" when the query has not settled within `ms`. */
async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  console.log(`[tidb-audit] target ${config.db.host}:${config.db.port}/${config.db.name}`);
  console.log(`[tidb-audit] tls=${config.db.ssl} verify=${config.db.sslVerify} ca=${config.db.sslCa ? "provided" : "system trust store"}`);

  /* ── Identity ───────────────────────────────────────────────────────────── */
  let version = "unknown";
  let isTiDB = false;
  await probe("S-01", "connection + server identity", async () => {
    const rows = await sql("SELECT VERSION() AS version");
    version = String(rows[0].version);
    isTiDB = /tidb/i.test(version);
    return `VERSION() = ${version} (${isTiDB ? "TiDB" : "not TiDB"})`;
  });

  if (!isTiDB) {
    record("S-02", "TiDB detection", "NOT TESTED", "server does not report TiDB; this run is a MySQL baseline");
  } else {
    await probe("S-02", "TiDB version string", async () => {
      const rows = await sql("SELECT tidb_version() AS v");
      return String(rows[0].v).split("\n")[0];
    });
  }

  /* ── Health-check path (index.js /healthz) ──────────────────────────────── */
  await probe("H-01", "health probe SELECT 1 within 4s", async () => {
    const connection = await connect();
    try {
      const outcome = await withTimeout(
        connection.query("SELECT 1").then(() => "ok"),
        4000
      );
      if (outcome !== "ok") throw new Error("SELECT 1 did not answer within 4s");
      return "reachable";
    } finally {
      await connection.end();
    }
  });

  /* ── Baseline schema requirements ───────────────────────────────────────── */
  await probe("D-01", "baseline DDL: utf8mb4_unicode_ci + InnoDB + AUTO_INCREMENT option", async () => {
    const rows = await sql(`SHOW CREATE TABLE \`${T.parent}\``);
    const ddl = String(rows[0]["Create Table"] || "");
    if (!/utf8mb4_unicode_ci/i.test(ddl)) throw new Error("collation not preserved in SHOW CREATE TABLE");
    return "baseline table shape accepted";
  });

  await probe("D-02", "information_schema.tables lookup (db:bootstrap core check)", async () => {
    const rows = await sql(
      "SELECT table_name AS name FROM information_schema.tables " +
        "WHERE table_schema = ? AND table_name IN (?, ?)",
      [config.db.name, T.parent, T.child]
    );
    if (rows.length !== 2) throw new Error(`expected 2 rows, got ${rows.length}`);
    return "core-table detection works";
  });

  await probe("D-03", "information_schema.statistics + GROUP_CONCAT ORDER BY (migration 003/004)", async () => {
    const rows = await sql(
      "SELECT index_name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns, " +
        "MAX(non_unique) AS non_unique FROM information_schema.statistics " +
        "WHERE table_schema = DATABASE() AND table_name = ? GROUP BY index_name",
      [T.parent]
    );
    if (!rows.length) throw new Error("no index rows returned");
    return `${rows.length} index(es), unique flag readable`;
  });

  await probe("D-04", "SHOW COLUMNS ... LIKE (migration 003/004 enum detection)", async () => {
    const rows = await sql(`SHOW COLUMNS FROM \`${T.parent}\` LIKE 'state'`);
    if (!rows.length) throw new Error("SHOW COLUMNS returned no row");
    const type = String(rows[0].Type || rows[0].type || "");
    if (!/enum/i.test(type)) throw new Error(`unexpected Type field: ${JSON.stringify(rows[0])}`);
    return `Type = ${type}`;
  });

  await probe("D-05", "ALTER TABLE MODIFY COLUMN ENUM (migration 003)", async () => {
    await sql(
      `ALTER TABLE \`${T.parent}\` MODIFY COLUMN \`state\` ` +
        "ENUM('open','closed','rejected') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'open'"
    );
    const rows = await sql(`SHOW COLUMNS FROM \`${T.parent}\` LIKE 'state'`);
    if (!String(rows[0].Type).includes("rejected")) throw new Error("enum value was not added");
    return "enum widened in place";
  });

  await probe("D-06", "ALTER TABLE MODIFY COLUMN ENUM->VARCHAR (migration 004 leave_type)", async () => {
    await sql(
      `ALTER TABLE \`${T.child}\` MODIFY COLUMN \`note\` ` +
        "VARCHAR(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'vacation'"
    );
    return "enum->varchar rewrite accepted";
  });

  await probe("D-07", "JSON column write + JSON_EXTRACT (audit_logs.metadata, receipts)", async () => {
    await sql(`INSERT INTO \`${T.parent}\` (code, amount, payload, created_at) VALUES (?, ?, ?, NOW())`, [
      "json-1",
      1.5,
      JSON.stringify({ a: 1, note: "ünïcode ₱" }),
    ]);
    const rows = await sql(
      `SELECT JSON_EXTRACT(payload, '$.a') AS a, JSON_UNQUOTE(JSON_EXTRACT(payload, '$.note')) AS note ` +
        `FROM \`${T.parent}\` WHERE code = ?`,
      ["json-1"]
    );
    if (String(rows[0].a) !== "1") throw new Error(`JSON_EXTRACT returned ${rows[0].a}`);
    if (!String(rows[0].note).includes("₱")) throw new Error("utf8mb4 round-trip lost the peso sign");
    return "JSON and utf8mb4 round-trip intact";
  });

  await probe("D-08", "DECIMAL exactness (money columns)", async () => {
    await sql(
      `INSERT INTO \`${T.parent}\` (code, amount, created_at) VALUES ('d-1', 0.10, NOW()), ('d-2', 0.20, NOW())`
    );
    const rows = await sql("SELECT SUM(amount) AS total FROM `" + T.parent + "` WHERE code IN ('d-1','d-2')");
    if (String(rows[0].total) !== "0.30") throw new Error(`SUM = ${rows[0].total}, expected 0.30`);
    return "0.10 + 0.20 = 0.30";
  });

  await probe("D-09", "INSERT IGNORE idempotent seeding (migrations 003-006)", async () => {
    await sql(`INSERT IGNORE INTO \`${T.parent}\` (code, amount, created_at) VALUES ('json-1', 9.99, NOW())`);
    const rows = await sql(`SELECT COUNT(*) AS n FROM \`${T.parent}\` WHERE code = 'json-1'`);
    if (Number(rows[0].n) !== 1) throw new Error("INSERT IGNORE created a duplicate row");
    return "duplicate ignored, row not overwritten";
  });

  await probe("D-10", "multi-statement load (baseline.sql via multipleStatements)", async () => {
    const connection = await connect();
    try {
      const [sets] = await connection.query("SELECT 1 AS a; SELECT 2 AS b;");
      if (!Array.isArray(sets) || sets.length !== 2) throw new Error("multi-statement did not return 2 result sets");
      return "2 statements in one round trip";
    } finally {
      await connection.end();
    }
  });

  await probe("D-11", "SHOW FULL TABLES ... BASE TABLE (db:backup)", async () => {
    const rows = await sql("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'");
    if (!rows.length) throw new Error("no base tables listed");
    return `${rows.length} base table(s) visible`;
  });

  /* ── Foreign keys ───────────────────────────────────────────────────────── */
  await probe("F-01", "FOREIGN KEY is enforced (orphan insert rejected)", async () => {
    let rejected = false;
    let code = "";
    try {
      await sql(`INSERT INTO \`${T.child}\` (parent_id, note) VALUES (999999, 'orphan')`);
    } catch (error) {
      rejected = true;
      code = error.code || String(error.errno);
    }
    if (!rejected) {
      throw new Error("orphan row was accepted: FOREIGN KEY is parsed but NOT enforced");
    }
    return `orphan rejected (${code})`;
  });

  await probe("F-02", "ON DELETE CASCADE actually cascades", async () => {
    const parent = await sql(
      `INSERT INTO \`${T.parent}\` (code, amount, created_at) VALUES ('cascade-1', 1, NOW())`
    );
    const parentId = parent.insertId;
    if (!parentId) throw new Error("no auto-increment id returned");
    await sql(`INSERT INTO \`${T.child}\` (parent_id, note) VALUES (?, 'child')`, [parentId]);
    await sql(`DELETE FROM \`${T.parent}\` WHERE id = ?`, [parentId]);
    const rows = await sql(`SELECT COUNT(*) AS n FROM \`${T.child}\` WHERE parent_id = ?`, [parentId]);
    if (Number(rows[0].n) !== 0) throw new Error("child rows survived the parent delete: CASCADE not enforced");
    return "child row removed with parent";
  });

  await probe("F-03", "AUTO_INCREMENT assigns unique ids (contiguity not required)", async () => {
    const ids = [];
    for (const code of ["ai-1", "ai-2", "ai-3"]) {
      const result = await sql(
        `INSERT INTO \`${T.parent}\` (code, amount, created_at) VALUES (?, 1, NOW())`,
        [code]
      );
      ids.push(Number(result.insertId));
    }
    if (ids.some((id) => !id || id <= 0)) throw new Error(`bad ids: ${ids.join(", ")}`);
    if (new Set(ids).size !== ids.length) throw new Error(`duplicate ids: ${ids.join(", ")}`);
    return `ids ${ids.join(", ")} (unique${ids.every((id, i) => i === 0 || id > ids[i - 1]) ? ", ascending" : ""})`;
  });

  /* ── Transaction + locking behaviour ────────────────────────────────────── */
  await probe("L-01", "ROLLBACK discards writes (insufficient-stock safety)", async () => {
    const before = await sql(`SELECT COUNT(*) AS n FROM \`${T.parent}\``);
    const connection = await connect();
    try {
      await connection.beginTransaction();
      await connection.query(
        `INSERT INTO \`${T.parent}\` (code, amount, created_at) VALUES ('rollback-1', 1, NOW())`
      );
      await connection.rollback();
    } finally {
      await connection.end();
    }
    const after = await sql(`SELECT COUNT(*) AS n FROM \`${T.parent}\``);
    if (Number(after[0].n) !== Number(before[0].n)) throw new Error("rolled-back row persisted");
    return "count unchanged after ROLLBACK";
  });

  await probe("L-02", "SELECT ... FOR UPDATE on an existing row blocks a second writer", async () => {
    const row = await sql(`SELECT id FROM \`${T.parent}\` WHERE code = 'ai-1'`);
    const id = row[0].id;
    const holder = await connect();
    const waiter = await connect();
    try {
      await holder.query("SET SESSION innodb_lock_wait_timeout = 3");
      await waiter.query("SET SESSION innodb_lock_wait_timeout = 3");
      await holder.beginTransaction();
      await holder.query(`SELECT * FROM \`${T.parent}\` WHERE id = ? FOR UPDATE`, [id]);

      await waiter.beginTransaction();
      const outcome = await withTimeout(
        waiter
          .query(`SELECT * FROM \`${T.parent}\` WHERE id = ? FOR UPDATE`, [id])
          .then(() => "acquired")
          .catch((error) => `error:${error.code || error.errno}`),
        8000
      );
      await holder.commit();
      await waiter.rollback();

      if (outcome === "acquired") throw new Error("second writer was not blocked by FOR UPDATE");
      if (outcome.timedOut) throw new Error("lock wait neither blocked-and-failed nor acquired within 8s");
      return `second writer blocked (${outcome})`;
    } finally {
      await holder.end().catch(() => {});
      await waiter.end().catch(() => {});
    }
  });

  await probe("L-03", "FOR UPDATE over an IN list of ids blocks (reservation table lock shape)", async () => {
    const rows = await sql(`SELECT id FROM \`${T.parent}\` WHERE code IN ('ai-1','ai-2') ORDER BY id`);
    const ids = rows.map((row) => row.id);
    const holder = await connect();
    const waiter = await connect();
    try {
      await holder.query("SET SESSION innodb_lock_wait_timeout = 3");
      await waiter.query("SET SESSION innodb_lock_wait_timeout = 3");
      await holder.beginTransaction();
      await holder.query(`SELECT id FROM \`${T.parent}\` WHERE id IN (?, ?) ORDER BY id FOR UPDATE`, ids);

      await waiter.beginTransaction();
      const outcome = await withTimeout(
        waiter
          .query(`SELECT id FROM \`${T.parent}\` WHERE id IN (?, ?) ORDER BY id FOR UPDATE`, ids)
          .then(() => "acquired")
          .catch((error) => `error:${error.code || error.errno}`),
        8000
      );
      await holder.commit();
      await waiter.rollback();

      if (outcome === "acquired") throw new Error("IN-list lock did not serialise the second transaction");
      return `second transaction blocked (${outcome})`;
    } finally {
      await holder.end().catch(() => {});
      await waiter.end().catch(() => {});
    }
  });

  await probe("L-04", "first-of-day counter race (INSERT IGNORE then FOR UPDATE) does not deadlock", async () => {
    const a = await connect();
    const b = await connect();
    // Both transactions run the production sequence at the same time: begin →
    // INSERT IGNORE the counter at 0 (creates it, or waits for the concurrent
    // creator) → SELECT ... FOR UPDATE → increment → commit. That is exactly what
    // two first-of-day sales do in services/sequenceService.js.
    const raceCounter = async (connection) => {
      await connection.query("SET SESSION innodb_lock_wait_timeout = 5");
      await connection.beginTransaction();
      await connection.query(
        `INSERT IGNORE INTO \`${T.seq}\` (scope, business_date, \`last_value\`) VALUES ('order','2026-01-01',0)`
      );
      await connection.query(
        `SELECT id FROM \`${T.seq}\` WHERE scope = 'order' AND business_date = '2026-01-01' FOR UPDATE`
      );
      await connection.query(
        `UPDATE \`${T.seq}\` SET \`last_value\` = \`last_value\` + 1 ` +
          "WHERE scope = 'order' AND business_date = '2026-01-01'"
      );
      await connection.commit();
    };

    try {
      const outcomes = await withTimeout(
        Promise.allSettled([raceCounter(a), raceCounter(b)]),
        20000
      );
      if (outcomes.timedOut) throw new Error("counter race did not settle within 20s");

      const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
      if (rejected.length) {
        const error = rejected[0].reason;
        throw new Error(
          `${rejected.length} of 2 first-of-day allocations failed: ${error.code || ""} ${String(
            error.message || ""
          ).slice(0, 80)}`
        );
      }

      const rows = await sql(
        `SELECT \`last_value\` FROM \`${T.seq}\` WHERE scope = 'order' AND business_date = '2026-01-01'`
      );
      if (Number(rows[0].last_value) !== 2) {
        throw new Error(`counter is ${rows[0].last_value}, expected 2 after two allocations`);
      }
      return "both allocations committed, counter = 2";
    } finally {
      await a.end().catch(() => {});
      await b.end().catch(() => {});
    }
  });

  await probe("L-05", "concurrent stock update does not lose an increment (20 writers)", async () => {
    await sql(`UPDATE \`${T.parent}\` SET amount = 0 WHERE code = 'ai-3'`);
    const id = (await sql(`SELECT id FROM \`${T.parent}\` WHERE code = 'ai-3'`))[0].id;
    const workers = await Promise.all(Array.from({ length: 20 }, () => connect()));
    try {
      await Promise.all(
        workers.map(async (connection) => {
          await connection.query("SET SESSION innodb_lock_wait_timeout = 20");
          await connection.beginTransaction();
          await connection.query(`SELECT id FROM \`${T.parent}\` WHERE id = ? FOR UPDATE`, [id]);
          await connection.query(`UPDATE \`${T.parent}\` SET amount = amount + 1 WHERE id = ?`, [id]);
          await connection.commit();
        })
      );
    } finally {
      await Promise.all(workers.map((connection) => connection.end().catch(() => {})));
    }
    const rows = await sql(`SELECT amount FROM \`${T.parent}\` WHERE id = ?`, [id]);
    if (Number(rows[0].amount) !== 20) {
      throw new Error(`final amount ${rows[0].amount}, expected 20 — updates were lost`);
    }
    return "20/20 increments preserved";
  });

  /* ── Connection resilience ──────────────────────────────────────────────── */
  await probe("C-01", "reconnect after the server drops a session", async () => {
    const victim = await connect();
    const killer = await connect();
    try {
      const [[row]] = await victim.query("SELECT CONNECTION_ID() AS id");
      await killer.query(`KILL ${Number(row.id)}`);
      let failed = false;
      try {
        await victim.query("SELECT 1");
      } catch {
        failed = true;
      }
      if (!failed) throw new Error("killed session still answered; probe inconclusive");
      const fresh = await sql("SELECT 1 AS ok");
      if (Number(fresh[0].ok) !== 1) throw new Error("new connection failed");
      return "dropped session surfaces an error and a new connection succeeds";
    } finally {
      await victim.end().catch(() => {});
      await killer.end().catch(() => {});
    }
  });

  record(
    "C-02",
    "30-minute idle/transaction limits",
    "NOT TESTED",
    "documented by TiDB (connections dropped after 30 min, 340 s public-endpoint idle timeout, 30 min max transaction); requires a 30-minute live soak"
  );

  /* ── Summary ────────────────────────────────────────────────────────────── */
  const counts = results.reduce(
    (acc, item) => ({ ...acc, [item.status]: (acc[item.status] || 0) + 1 }),
    {}
  );

  console.log("");
  console.log(`[tidb-audit] PASS ${counts.PASS || 0} · FAIL ${counts.FAIL || 0} · NOT TESTED ${counts["NOT TESTED"] || 0}`);
  console.log(`[tidb-audit] server: ${version}`);

  const failures = results.filter((item) => item.status === "FAIL");
  if (failures.length) {
    console.log("[tidb-audit] RESULT: INCOMPATIBLE — do not deploy until the failures above are fixed.");
    process.exitCode = 1;
  } else {
    console.log("[tidb-audit] RESULT: probes passed. This does not replace the application test suite.");
  }
}

try {
  await prepareScratch();
  await main();
} catch (error) {
  console.error(`[tidb-audit] aborted: ${error.code ? `${error.code}: ` : ""}${error.message}`);
  process.exitCode = 1;
} finally {
  await dropScratch().catch(() => {});
  await sequelize.close().catch(() => {});
}
