# TiDB Cloud Starter compatibility audit

**Date:** 27 November 2026
**Target:** TiDB Cloud Starter (MySQL-compatible), free tier only
**Repository:** `ramerroblopogi/wildflour-resto-os`, branch `main`
**Render service:** `wildflour-resto-os` (Blueprint, one web service, Singapore)

---

## 0. Verdict

**The audit is not complete, and the application is not cleared for TiDB yet.**

| | |
|---|---|
| Static audit (what the code actually executes) | **Complete** — result below |
| Executable probe suite | **Built and validated** on MySQL 8.4 — **not yet run on TiDB** |
| Application test suite (173 tests) on TiDB | **BLOCKED** — no TiDB instance exists |
| Deploy | **HOLD** — per the agreed rule, no deploy before the audit passes |

One thing must happen before any deploy:

1. A free TiDB Cloud Starter instance must exist, so the probes and the 179-test
   suite can actually run against it (§8). No TiDB account, API key or
   connection string exists on this machine, and creating one requires an
   interactive TiDB Cloud sign-up that only you can complete.

The **pre-existing first-of-day deadlock** found by this audit (§5) is no longer
an open decision: it was fixed on 27 November 2026 with an approved, narrowly
scoped change and is covered by new regression tests.

Nothing was deployed, no database was created, no paid resource was touched, and
the Hostinger production deployment, the domain and `XianFire-Unified-Platform`
were not modified.

---

## 1. What was actually executed

The probe suite `database/tidbCompatibility.js` (`npm run db:tidb:check`) was
written for this audit and run against the disposable local database
`wildflour_restaurant_test` (MySQL 8.4.3, rebuilt from
`database/schema/baseline.sql` + migrations 001–007: **5 roles, 22 permissions,
38 application tables**).

First run, before the fix in §5:

```
PASS 21 · FAIL 1 · NOT TESTED 2      (FAIL = L-04, first-of-day counter deadlock)
```

After the fix (§5), on the same database:

```
PASS 22 · FAIL 0 · NOT TESTED 2
```

Neither run proves TiDB compatibility. They establish the MySQL baseline, prove
the suite works, and caught a real defect. The same command, pointed at TiDB, is
what produces the TiDB verdict.

The suite creates only `_tidbcheck_*` scratch tables inside the target database
and drops them afterwards (verified: 0 left behind). It never drops a database
and never writes to an application table.

---

## 2. Compatibility result by area

Legend: **PASS** = verified by execution or by exhaustive inspection of the code
the app runs · **FAIL** = verified failure or unsupported usage found ·
**NOT TESTED** = not exercised · **BLOCKED** = cannot be executed until a TiDB
instance exists.

### 2.1 Sequelize / driver / configuration

| Item | Status | Evidence |
|---|---|---|
| Sequelize dialect `mysql` (TiDB speaks the MySQL protocol) | **PASS** | `models/db.js` — `dialect: "mysql"`, `mysql2` driver |
| Driver + pool (`max 10, min 0, acquire 30 s, idle 10 s`) | **PASS** | `models/db.js` |
| `DB_*` variables incl. non-3306 port | **PASS** | `config/env.js` reads `DB_HOST/PORT/NAME/USER/PASSWORD` |
| TLS: `DB_SSL`, `DB_SSL_VERIFY` (default true), `DB_SSL_CA` with `\n` expansion | **PASS** | `config/env.js`, `models/db.js` `dialectOptions` |
| Certificate verification never disabled to "make it work" | **PASS** | `rejectUnauthorized` defaults to `true`; `render.yaml` pins `DB_SSL_VERIFY=true` |
| No hardcoded credentials | **PASS** | `render.yaml` uses `sync: false` / `generateValue`; secrets live in dashboard env |
| TLS handshake against TiDB's actual certificate | **BLOCKED** | needs a live cluster |
| Recovery from TiDB's 30-minute connection drop | **NOT TESTED** | documented limit; needs a 30-minute soak (§6) |

### 2.2 Schema, DDL and migrations

| Item | Status | Evidence |
|---|---|---|
| Baseline dump loads (`utf8mb4_unicode_ci`, `ENGINE=InnoDB`, `AUTO_INCREMENT=` option) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-01 ran on MySQL 8.4 |
| `utf8mb4_unicode_ci` supported by TiDB | **PASS** (documentary) | TiDB supports collation id 224; still unproven on the instance |
| JSON column (`audit_logs.metadata`, receipt `lines`/`payments`) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-07 |
| `ENUM` columns and `ALTER TABLE … MODIFY COLUMN ENUM` (migration 003) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probes D-04/D-05 |
| `ENUM` → `VARCHAR(30)` rewrite (migration 004 `leave_type`) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-06 |
| `INSERT IGNORE` seeding, never overwrites | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-09 |
| `information_schema.statistics` + `GROUP_CONCAT(… ORDER BY …)` (003/004 helpers) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-03 |
| `SHOW COLUMNS … LIKE` (003/004 enum detection) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-04 |
| Multi-statement baseline load (`multipleStatements: true`) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-10 |
| Migrations 001–007 end to end | **PASS** (MySQL) / **BLOCKED** (TiDB) | `db:test:setup` applied all 7 |
| 38 application tables + `schema_migrations` | **PASS** (MySQL) / **BLOCKED** (TiDB) | 39 base tables counted |
| `AUTO_INCREMENT` uniqueness (contiguity not required) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe F-03 |
| DECIMAL money arithmetic exact | **PASS** (MySQL) / **BLOCKED** (TiDB) | probe D-08 |
| Foreign keys enforced (incl. `ON DELETE CASCADE`) | **PASS** (MySQL) / **BLOCKED** (TiDB) | probes F-01/F-02 — see §3, this is the highest TiDB risk |
| Migration rollback (`db:rollback`) | **NOT TESTED** | not part of a deploy; `down()` refuses to drop populated tables |

### 2.3 Bootstrap (`db:bootstrap`)

| Item | Status |
|---|---|
| Empty database → baseline → 001–007 → 5 roles / 22 permissions / 1 Admin | **PASS** on MySQL (fresh-DB proof, earlier run) · **BLOCKED** on TiDB |
| Second bootstrap is a no-op | **PASS** on MySQL · **BLOCKED** on TiDB |
| Existing Admin password never overwritten | **PASS** on MySQL (proved against a clone of the real dev DB) · **BLOCKED** on TiDB |
| No duplicate roles/permissions | **PASS** on MySQL · **BLOCKED** on TiDB |
| Refuses a partially provisioned database | **PASS** by inspection (`bootstrap.js`, 8 core tables) |
| Cannot drop/truncate/reset anything | **PASS** by inspection — no `DROP`/`TRUNCATE` anywhere in the bootstrap path |

### 2.4 Business workflows

All of these exist as automated tests and pass on MySQL. None has been executed
against TiDB, so all are **BLOCKED**.

| Workflow | Existing proof (MySQL) | TiDB |
|---|---|---|
| Payment deducts ingredients exactly once | `p5-inventory`, `p4-pos-orders` | **BLOCKED** |
| Duplicate payment request does not double-deduct | idempotency key + `stock_deducted_at` | **BLOCKED** |
| Insufficient stock rolls the payment back | `InventoryError` → rollback | **BLOCKED** |
| Refund restores stock exactly once | `restoreSaleConsumption` | **BLOCKED** |
| Concurrent payments keep inventory consistent | row locks in id order | **BLOCKED** |
| Inventory ledger consistent | append-only `stock_movements` | **BLOCKED** |
| Seated reservation → POS order, no duplicate active order | `p7-reservation-pos` | **BLOCKED** |
| Paid order completes reservation and releases tables | `completeReservationForOrder` | **BLOCKED** |
| Failed transaction leaves no inconsistent reservation state | single transaction | **BLOCKED** |
| Five roles / 22 permissions intact, Admin not overwritten | seed + `p1` tests | **BLOCKED** |
| Audit log written in the same transaction | `recordAudit({ transaction })` | **BLOCKED** |
| Concurrency: 20 writers on one inventory row | probe L-05 → **20/20 increments** | **BLOCKED** |

---

## 3. TiDB-specific limitations that matter here

Verified against the official documentation, not assumed:

| TiDB limitation | Source | Impact on Wildflour |
|---|---|---|
| No stored procedures, functions, triggers, events, UDFs | mysql-compatibility | **None** — the repo contains none (0 matches for `CREATE TRIGGER/PROCEDURE/EVENT`). All logic is in services. |
| `SKIP LOCKED` unsupported | mysql-compatibility | **None** — not used anywhere. |
| `SELECT … LOCK IN SHARE MODE` unsupported | pessimistic-transaction | **None** — not used. |
| Views not updatable | mysql-compatibility | **None** — no views exist. |
| `CREATE TABLE … AS SELECT`, `CHECK/OPTIMIZE/REPAIR TABLE` unsupported | mysql-compatibility | **None** — not used. |
| `FULLTEXT`/`SPATIAL` limited | mysql-compatibility | **None** — not used. |
| **No gap locking**; range `FOR UPDATE` does not block inserts in the range | pessimistic-transaction | **Relevant** — see §5. Point-get and `IN`-list locks on existing rows *do* block (probe L-02/L-03 pass on MySQL; must be re-run on TiDB). Reservation double-booking prevention relies exactly on those point/`IN`-list locks, so it should hold — but it is unproven on TiDB. |
| **Foreign keys**: parsed but not enforced before v6.6; GA in v8.5 | constraints / foreign-key | **Highest risk.** 56 foreign-key constraints carry the schema (`ON DELETE CASCADE`, `SET NULL`, `RESTRICT`). If the Starter instance runs a version where FKs are not enforced, cascade deletes and orphan protection silently stop working. Probe F-01/F-02 decides this — it must be run, not assumed. |
| Session/connection dropped after ~30 min; 340 s idle timeout on the AWS public endpoint | serverless-limitations | Low: Sequelize pool `idle: 10 s` recycles connections long before 30 min. A long upload/report could still be cut. |
| Transaction longer than 30 min forbidden | serverless-limitations | Low: every app transaction is seconds. |
| Quota exhaustion **refuses new connections** until monthly reset | serverless-limitations | **Outage risk**: `/healthz` would return 503, Render would restart-loop the service. |
| `information_schema.tables.table_rows` is approximate/stale | mysql-compatibility (performance/statistics) | Cosmetic: `/admin/system` shows row estimates. |
| `lower_case_table_names = 2` only | mysql-compatibility | None: all table names are lowercase. |

---

## 4. Required code changes for TiDB

**None identified so far.** Every SQL construct the app issues is in TiDB's
supported set. That statement covers static analysis only; the probe run and the
173-test suite on the real instance are what turn it into a claim.

Explicitly checked and **not** present: triggers, stored procedures, events,
UDFs, views, `SKIP LOCKED`, `LOCK IN SHARE MODE`, generated columns,
partitioning, `FULLTEXT`, `SPATIAL`, `SET GLOBAL`, `CREATE USER`, `GET_LOCK`.

---

## 5. Finding (FIXED): first-of-day document number could deadlock

**This is a pre-existing defect, not a TiDB issue.** It reproduces on MySQL 8.4.
It was fixed on 27 November 2026; the fix was approved before it was applied.

### 5.1 Original defect

- **Where:** `services/sequenceService.js` → `nextDocumentNumber()`, called
  inside the transaction from `services/posService.js:481` (order number),
  `posService.js:1100` (refund) and `services/receiptService.js:66` (receipt).
- **What happened:** when the counter row for `(scope, business_date)` did not
  exist yet — the first sale of each business day — two transactions both
  `SELECT … FOR UPDATE` a row that did not exist, then both `INSERT` it. On
  InnoDB the two gap locks are mutually compatible, so the inserts queued behind
  each other and one transaction was killed:

  ```
  [FAIL] L-04  first-of-day counter race — loser failed with ER_LOCK_DEADLOCK
               (Deadlock found when trying to get lock; try restarting transaction)
  ```

  The retry loop caught only `SequelizeUniqueConstraintError` (ER_DUP_ENTRY /
  1062), so the deadlocked sale was not retried — it failed with a server error.
- **Severity:** low probability (two orders/refunds/receipts in the same instant
  at the start of a business day), but on the payment path, so the outcome was a
  failed checkout rather than a wrong number. No data corruption: the
  transaction rolled back.

### 5.2 Exact fix

The counter row is now created before it is locked, so the lock is always a
point lock on a real row:

```js
const ENSURE_COUNTER_SQL =
  "INSERT IGNORE INTO pos_document_sequences " +
  "(scope, business_date, `last_value`, created_at, updated_at) " +
  "VALUES (?, ?, 0, NOW(), NOW())";

// inside the caller's transaction, before every attempt:
await sequelize.query(ENSURE_COUNTER_SQL, { replacements: [scope, businessDate], transaction });
// then the existing SELECT ... FOR UPDATE → UPDATE path
```

Order inside one attempt is now `INSERT IGNORE (0)` → `SELECT … FOR UPDATE` →
`UPDATE`, all in the caller's transaction.

- **Numbering unchanged:** `0` → first `UPDATE` yields `…-0001`; prefixes, date
  stamp and 4-digit padding are untouched.
- **Transaction boundaries unchanged:** the same caller transaction is used; no
  new `sequelize.transaction`, no autocommit statement.
- **Rollback unchanged:** the counter row and its increment are written in the
  caller's transaction, so a failed payment/refund/receipt still discards both
  and leaves no gap (`last_value = 0` consumes no number).
- **Removed:** the old `INSERT … VALUES (1)` branch for a missing counter row —
  the statement that participated in the deadlock. If a row were somehow not
  visible after `INSERT IGNORE`, the loop now retries (max 4) and then raises a
  clear error instead of allocating a possibly colliding number.
- **Business rules untouched:** no change to payment, refund, receipt, inventory
  or reservation logic.

### 5.3 Files modified

| File | Change |
|---|---|
| `services/sequenceService.js` | `INSERT IGNORE` counter bootstrap before the `FOR UPDATE`; dropped the racing `INSERT … VALUES (1)` branch; unchanged numbering and transaction use |
| `tests/p4-document-numbers.test.js` | **new** — 6 regression tests (below) |
| `database/tidbCompatibility.js` | probe L-04 now runs the production shape (`INSERT IGNORE` → `FOR UPDATE` → increment) and asserts both first-of-day allocations commit, instead of asserting the old deadlock |
| `docs/tidb-compatibility-audit.md` | this section, plus updated verdict/risk entries |

### 5.4 Before-and-after test results

MySQL 8.4.3, database `wildflour_restaurant_test` (baseline + migrations
001–007). The new test file was run twice: once against the pre-fix
`services/sequenceService.js` from `HEAD`, then against the fix.

| Run | Result |
|---|---|
| `tests/p4-document-numbers.test.js`, **before** the fix | **1 failed, 5 passed** — first-of-day test failed with `Deadlock found when trying to get lock; try restarting transaction` |
| `tests/p4-document-numbers.test.js`, **after** the fix | **6 passed** |
| Full suite (`npm test`), after the fix | **21 suites passed, 179 tests passed** (was 20 suites / 173 tests before the new file) |
| Probe suite (`DB_NAME=wildflour_restaurant_test node database/tidbCompatibility.js`), after the fix | **PASS 22 · FAIL 0 · NOT TESTED 2** (was PASS 21 · FAIL 1 · NOT TESTED 2) |

What the new tests cover:

| Test | Asserts |
|---|---|
| two simultaneous first-of-day requests | both commit; `…-0001` and `…-0002`; counter = 2 (a barrier releases both transactions' first counter statement together, so the race is real, not incidental) |
| two simultaneous sales | `createOrder` ×2 both succeed with distinct `WF-YYYYMMDD-NNNN` numbers |
| rolled-back allocation | a transaction that allocates then throws leaves **no** counter row and no consumed number; the next committed allocation reuses `-0001` |
| numbering format / per-scope sequences | `WF-`, `RCPT-`, `RFND-` sequences stay independent and zero-padded |
| payment rolled back by stock shortage | `INSUFFICIENT_STOCK` leaves the order open, no payment, no receipt, and the receipt counter unchanged |
| two simultaneous refunds on one order | exactly one refund commits, the other fails `ORDER_NOT_PAID`, and the refund counter advances by exactly 1 |

The deadlock was not introduced by TiDB and is not specific to it; the fix also
removes the gap-lock dependence, which is the construct TiDB handles differently
(no gap locking).

**Residual risk (measured, not assumed) — still open:** the fix removes the
deadlock for the audited two-sale case, but not at higher contention.
6 simultaneous first-of-day allocations over 10 fresh business dates
(MySQL 8.4.3) gave **2 of 6 committed per round, 4 failed with
`ER_LOCK_DEADLOCK`, 0 duplicate numbers and 0 gaps**. The pre-fix service,
measured the same way, was worse and unstable (1/6, 1/6, 6/6 committed).

Cause: a losing `INSERT IGNORE` keeps a shared lock on the now-existing counter
row until commit, and its following `SELECT … FOR UPDATE` needs an exclusive
lock on that same row. Several losers upgrading S→X on one row deadlock; MySQL
aborts the transaction, so it cannot be retried inside the caller's transaction,
and the sale fails cleanly (rollback, no wrong or duplicated number).

Not affected: the audited two-sale case, and every allocation after the first of
the day (the counter row already exists, so there is no insert and no S lock).
Removing the residual needs a change **beyond this approved fix** — either
serialising counter creation on a stable pre-existing anchor row before the
`INSERT IGNORE`, or creating each day's counter rows up front (e.g. when the
first shift opens). Both are proposals only; neither is applied.

Alternative considered and rejected: retrying on 1213 inside the transaction. A
deadlocked transaction is already aborted; a statement-level retry cannot work.

---

## 6. Free-tier limits and what they mean operationally

TiDB Cloud Starter, MySQL-compatible, free:

- **Up to 5 free Starter instances per organisation**; no credit card needed for
  the first five. This audit uses **one** instance and will not add a spending
  limit or paid quota.
- **5 GiB row storage.** A restaurant's transactional volume is far below this.
- **50 million Request Units per month.** Every query consumes RUs, including
  Render's health checks and the `db:bootstrap` run on each cold start
  (~30 metadata/seed statements per wake).
- **400 concurrent connections** (Sequelize uses at most 10).
- **Quota exhausted → new connections refused**, existing ones throttled, until
  the month resets. This is the one free-tier behaviour that can take the site
  down. Mitigations that do **not** cost money: keep `db:bootstrap` cheap, and
  watch the console's RU graph during the first week.
- **Backups: 1 day retention, no point-in-time recovery, no `BACKUP` statement.**
  Thin for financial records → run `npm run db:backup` (portable SQL dump) on a
  schedule, or accept the exposure.
- No database audit logging, no firewall rules, no private endpoints/VPC
  peering for Starter.

If a limit blocks safe operation, the correct response is to report it — not to
upgrade. **No paid tier will be enabled.**

---

## 7. Render configuration — status

| Requirement | Status |
|---|---|
| Exactly one web service in the Blueprint | **PASS** — `render.yaml` declares one `type: web` service |
| `DB_PORT` user-entered (TiDB uses 4000) | **PASS** — `sync: false` |
| `DB_SSL_CA` can carry a provider CA | **PASS** — `sync: false`, literal `\n` accepted |
| TLS on and verified | **PASS** (config) — `DB_SSL=true`, `DB_SSL_VERIFY=true` |
| Health check runs a real query | **PASS** — `/healthz` → `SELECT 1`, 4 s timeout, 503 on failure |
| `db:bootstrap` runs before the server starts | **PASS** — `npm run db:bootstrap && node index.js` |
| `db:bootstrap` proven against TiDB | **BLOCKED** |
| Blueprint applied / service created | **NOT DONE** — deliberately, pending §0 |

**Environment variables to enter on Render** (dashboard only — never paste them
into chat):

| Key | Value |
|---|---|
| `DB_HOST` | TiDB cluster host, from **Connect** in the TiDB console |
| `DB_PORT` | `4000` (use whatever the console shows) |
| `DB_NAME` | the database you created in the cluster (e.g. `wildflour`) |
| `DB_USER` | TiDB user, shown as `<prefix>.root` |
| `DB_PASSWORD` | TiDB password (shown once at cluster creation) |
| `DB_SSL_CA` | leave **empty** to validate against Node's trust store, or paste the CA downloaded from **Connect** |
| `ADMIN_EMAIL` | the first administrator's email |
| `ADMIN_PASSWORD` | a strong password (this is the only time it is set) |

`NODE_ENV`, `NODE_VERSION`, `DB_LOGGING`, `SESSION_SECRET`, `DB_SSL`,
`DB_SSL_VERIFY`, `ADMIN_NAME` are already fixed/generated in `render.yaml`.

---

## 8. How to finish this audit (the only remaining step)

Run everything against the free TiDB instance. Put credentials in a **gitignored
local file** (`.env.tidb-audit`, never committed, never pasted into chat):

```bash
# MySQL-compatible Starter connection from the TiDB console
DB_HOST=<host>
DB_PORT=4000
DB_USER=<prefix>.root
DB_PASSWORD=<password>
DB_NAME=wildflour_audit          # create this database first, in the console
DB_SSL=true
DB_SSL_VERIFY=true
DB_SSL_CA=                        # empty = system trust store
DB_LOGGING=false
NODE_ENV=development
```

Then:

```bash
# 1. Feature probes (DDL, locks, FKs, TLS, reconnect) — ~1 minute
set -a; . ./.env.tidb-audit; set +a
npm run db:tidb:check

# 2. Bootstrap on a genuinely empty database
npm run db:bootstrap

# 3. Second bootstrap must be a no-op (proves idempotency + password safety)
npm run db:bootstrap

# 4. Full application suite on the disposable TiDB test database
DB_TEST_NAME=wildflour_audit_test npm test
```

Stop conditions, exactly as agreed:

- any FAIL in step 1 → report the probe id and error, do not deploy;
- any migration error in step 2 → report the migration file and statement;
- step 3 reporting created roles/permissions, or a changed Admin password → stop;
- any failing financial or inventory test in step 4 → stop, do not deploy.

Only when all four are clean does the Render Blueprint get applied.

---

## 9. Remaining risks (accept or mitigate, before deploy)

1. **Foreign-key enforcement depends on the TiDB version.** If the instance
   does not enforce FKs, `ON DELETE CASCADE`/`SET NULL` silently do nothing.
   Probe F-01/F-02 must pass; if it fails, the honest options are to add explicit
   cascade deletes in the services or to not use TiDB.
2. **RU quota exhaustion takes the site down** until the monthly reset, with no
   graceful degradation. Not budgeted, not measurable before real traffic.
3. **One-day backup retention** on the only copy of financial records. Mitigate
   with scheduled `npm run db:backup` to off-provider storage.
4. **Render Free sleeps after 15 minutes idle**: ~1 minute cold start, and every
   wake re-runs `db:bootstrap`, consuming RUs.
5. **First-of-day deadlock** (§5) — **fixed** on 27 November 2026, with
   regression coverage.
6. **TiDB is not MySQL.** Behavioural differences (collation defaults, statistics,
   DDL edge cases) will keep surfacing; the 173-test suite is the safety net, and
   it must be run on TiDB, not only on MySQL.

---

## 10. Sign-off

- Compatibility result: **not established** — static audit clean, runtime
  audit pending.
- Deploy: **HOLD**.
- Paid resources created: **none**.
- Hostinger production, DNS/SSL, original final ZIP, `XianFire-Unified-Platform`:
  **untouched**.
