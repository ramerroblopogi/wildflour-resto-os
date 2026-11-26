# Staging reference data (TiDB)

`database/seeds/referenceData.js` prepares the reference data a **fresh** database
needs before any employee, POS shift or reservation can exist. It contains no
people and no transactions.

Prepared for TiDB staging. **It has not been run against TiDB.** It was verified
only against the disposable local test database (`wildflour_restaurant_test`).

## What it seeds

| Table | Rows | Source of the values |
| --- | --- | --- |
| `departments` | 4 | development database, read back row by row |
| `positions` | 13 | development database, read back row by row |
| `settings` | 34 | development database, read back row by row |

The 34 settings cover `brand`, `pos`, `inventory`, `reservations`, `integrations`
and `hr`. The tax rate (12), senior/PWD discounts (20), reservation rules, POS
terminal id and receipt footer are the verified business configuration — they were
not invented or re-derived.

### Deliberately excluded

Users, employees, password hashes, menu items, inventory items, suppliers,
restaurant tables, orders, receipts, reservations, payments, shifts, attendance,
leave, audit logs and anything flagged `is_sample_data = 1`.

## Unique keys and duplicate prevention

| Table | Natural key | Constraint |
| --- | --- | --- |
| `departments` | `name` | `UNIQUE KEY name` |
| `positions` | (`department_id`, `title`) | `UNIQUE KEY positions_department_id_title` |
| `settings` | `key` | `UNIQUE KEY key` |

Each row is looked up by its natural key inside one transaction:

- not present → `INSERT`
- present but different → `UPDATE`
- present and identical → untouched (row and `updated_at` are left alone)

Because the key is the business identity, a second run inserts nothing. The
script never hard-codes ids: `positions.department_id` is resolved by
department **name** at run time, so ids that differ from development are fine.

## Running it on a fresh staging database

```bash
# 1. Schema first (baseline + migrations + five roles + first administrator)
DB_NAME=<staging_db> DB_HOST=<tidb_host> DB_PORT=4000 DB_USER=<user> \
DB_PASSWORD=<password> DB_SSL=true npm run db:bootstrap

# 2. Reference data (dry run first — reports what would change, writes nothing)
DB_NAME=<staging_db> DB_HOST=<tidb_host> DB_PORT=4000 DB_USER=<user> \
DB_PASSWORD=<password> DB_SSL=true npm run db:seed:reference -- --dry-run

# 3. Apply
DB_NAME=<staging_db> DB_HOST=<tidb_host> DB_PORT=4000 DB_USER=<user> \
DB_PASSWORD=<password> DB_SSL=true npm run db:seed:reference
```

`DB_SSL=true` (plus `DB_SSL_CA` when the provider needs it) matches the
application's own connection settings; the script reuses
`models/db.js` → `dialectOptions`, so it connects exactly like the app.

Flags:

- `--dry-run` — opens a transaction, reports inserted/updated/unchanged, rolls back.
- `--insert-only` — never overwrites an existing value; only fills gaps. Use this
  if a staging admin has already tuned settings by hand.
- `--allow-production` — required when `NODE_ENV=production`; otherwise refused.

The script prints the target host, port and database before doing anything and
does not print the password.

## Verifying the result

```sql
SELECT COUNT(*) FROM departments;  -- expect 4
SELECT COUNT(*) FROM positions;    -- expect 13
SELECT COUNT(*) FROM settings;     -- expect 34

-- No duplicates possible on the natural keys:
SELECT name, COUNT(*) FROM departments GROUP BY name HAVING COUNT(*) > 1;
SELECT department_id, title, COUNT(*) FROM positions GROUP BY department_id, title HAVING COUNT(*) > 1;
SELECT `key`, COUNT(*) FROM settings GROUP BY `key` HAVING COUNT(*) > 1;

-- Every position resolves to a real department:
SELECT COUNT(*) FROM positions p LEFT JOIN departments d ON d.id = p.department_id WHERE d.id IS NULL;  -- expect 0

-- Nothing sample-like came along:
SELECT COUNT(*) FROM employees;  -- expect 0 on a fresh staging database
```

The script also prints `row counts now: departments 4, positions 13, settings 34`
at the end of a real run.

## Local verification performed

Against the rebuilt test database (baseline schema + migrations, no reference
rows of its own):

- dry run → `departments inserted 4, positions inserted 13, settings inserted 18,
  unchanged 16` (no rows written; transaction rolled back)
- run 1 → `departments inserted 4, positions inserted 13, settings inserted 18,
  unchanged 16`
- run 2 → `inserted 0, updated 0, unchanged 4/13/34`
- counts after run 2 → 4 / 13 / 34

Note that migrations 003–006 already `INSERT IGNORE` 16 of the 34 settings
(reservations, HR defaults, POS terminal, inventory flags). The seed reports them
as `unchanged`, which confirms the transcribed values match the schema defaults
instead of silently disagreeing with them. The other 18 settings exist only in
the development database, which is why a fresh database needs this seed.

That demonstrates both the "fresh database" path and the idempotency path. TiDB
itself was not contacted, so TiDB compatibility of this script is **not** claimed
here; `docs/tidb-compatibility-audit.md` covers the application-level probes.
