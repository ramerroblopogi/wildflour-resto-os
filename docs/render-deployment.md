# Render Deployment — Wildflour Resto OS

**Target:** Render Web Service (native Node runtime) + external managed MySQL 8
**Entry point:** `index.js` · **Runtime:** Node.js 22.23.5 (pinned in `render.yaml`)
**Build:** `npm ci --omit=dev` · **Start:** `npm run db:bootstrap && node index.js`
**Health check:** `GET /healthz` (200 when MySQL answers `SELECT 1`, 503 otherwise)

This document records what was verified on 26 November 2026 and what still
requires the owner's account actions. It does not claim a live deployment.

---

## 1. What Render can and cannot do for this app

| Need | Render | Result |
|---|---|---|
| Long-lived Node process, PORT injected | Web Service (native Node runtime) | Supported |
| HTTPS + managed TLS certificate | Automatic on `*.onrender.com` | Supported |
| MySQL database | **Not offered** (Render provides Postgres/Key Value only) | External MySQL required |
| Persistent filesystem | Not on Free plan; paid plans can attach a disk | Not needed: the app stores no uploads |
| Sessions | MySQL `sessions` table | Survives restarts and redeploys |
| Background jobs | None in the app | Not needed |

**Free plan limits that matter here** (Render docs, checked 26 Nov 2026):

- A Free web service **spins down after 15 minutes without traffic**; the next
  request takes roughly **one minute** to wake and shows a loading page.
- **750 instance hours/month** per workspace (one always-awake service is ~744 h,
  so a second Free service will exhaust the allowance).
- **512 MB RAM / 0.1 CPU**, **5 GB outbound bandwidth**, **500 build minutes**.
- **Ephemeral filesystem**: files written at runtime are lost on restart or
  spin-down. This app writes none — menus, receipts and sessions live in MySQL.
- Free services are explicitly not recommended by Render for production use.

The application is deployable on Free, but "always on" needs a paid instance
(from $7/month) and database-dependent work stops during a cold start.

---

## 2. MySQL: what is actually available

Render cannot host MySQL for free. Verified options:

| Option | Price | Persistence | TLS | Backups | Remote access | Connections | Verdict |
|---|---|---|---|---|---|---|---|
| **Aiven for MySQL — Developer** | **$5/mo** | 8 GB disk, 1 CPU / 1 GB RAM, dedicated VM, **always on** | Encrypted in transit and at rest | Daily full backup to remote storage (disaster recovery; no PITR on this tier) | Public endpoint, no static IP, networking included | `max_connections` = **76** (75 × 1 GB + 1) | Real MySQL 8, but **paid — not approved** |
| Aiven free MySQL | — | — | — | — | — | — | **Retired 6 Nov 2026**; remaining free services deleted 21 Dec 2026 |
| TiDB Cloud Starter (MySQL-compatible) | $0 within 5 GiB row storage + 50M RU/mo; **new connections refused** when quota is hit | 5 GiB row storage | **TLS mandatory**, publicly trusted CA | Daily, **1-day retention** | Public endpoint | 400 concurrent | **Selected (27 Nov 2026)** — not MySQL; audit in `docs/tidb-compatibility-audit.md` |
| PlanetScale MySQL | From **$39/mo** (3-node Vitess, 10 GB) | HA cluster | Yes | Yes | Public | High | Over budget for this app |
| MySQL container on Render | **$7/mo** instance + $0.25/GB disk | Render disk (paid plans only) | Self-managed | **None automatic** | Private unless exposed | Self-tuned | Single box, no backups, more ops work |
| Existing Hostinger MySQL | Sunk cost | Hostinger-managed | Hostinger-managed | Hostinger-managed | Shared hosting usually blocks remote 3306 | Shared | **Do not use** — couples Render to production and may expose live data |

**Decision (27 November 2026): TiDB Cloud Starter, free tier — no paid database.**
Aiven MySQL Developer ($5/mo) is genuine MySQL 8 but costs money, so it is no
longer the plan.

TiDB Starter is wire-compatible with MySQL, not identical to it. Relevant
differences: no stored procedures, functions, triggers or events; no
`SKIP LOCKED`; **no gap locking**; foreign keys are only enforced from v6.6 and
generally available in v8.5; views are not updatable; connections can be
dropped after 30 minutes and a transaction can run at most 30 minutes; quota
exhaustion **refuses new connections** until the monthly reset; backups keep
1 day.

The application's SQL avoids every unsupported construct, and no code change is
known to be required — but compatibility is **not yet proven**. The executable
audit (`npm run db:tidb:check`) and the 173-test suite have not run against a
real TiDB instance. See `docs/tidb-compatibility-audit.md` for the item-by-item
status, the one pre-existing payment-path defect it already found, and the exact
commands that finish the audit.

**Do not deploy before that audit passes.**

**No paid service was purchased or activated.** Choose a database before the
first deploy, otherwise the service cannot boot.

### Database preparation (any provider)

1. Create a MySQL 8 instance in the provider's console.
2. Create a database and a dedicated user with privileges on that database only.
3. Allow the public endpoint (`0.0.0.0/0` or the provider's "public access"
   toggle). Render Free egress IPs are not static, so an IP allow-list cannot be
   tightened to Render.
4. TLS: Aiven issues its own CA — download it and paste the PEM into `DB_SSL_CA`
   on Render (literal `\n` sequences are accepted). TiDB Cloud uses a publicly
   trusted CA, so leave `DB_SSL_CA` empty and keep `DB_SSL=true`.
5. Record the provider-assigned **port**; it is usually not 3306 (Aiven assigns
   a per-service port, TiDB uses 4000). Enter it as `DB_PORT` on Render.
6. Do **not** import the development database, and never point `DB_*` at the
   Hostinger production database.

---

## 3. Source repository

The project was not under version control. It is now a Git repository whose
committed tree contains only runtime source, deployment docs and
`.env.production.example`.

`.gitignore` excludes `.env`, every other `.env.*` file, `node_modules/`,
`backups/`, `database/backups/`, `public/uploads/`, `coverage/`, `dist/`, logs
and `local-login-credentials.txt`. Run `git ls-files | grep -i env` and confirm
that only `.env.example` and `.env.production.example` appear before pushing.

Pushing a commit to `main` triggers a redeploy (Render's default auto-deploy).

---

## 4. First deployment (owner actions)

1. Sign in to <https://dashboard.render.com> with the GitHub account that owns
   the repository (official OAuth flow; no token needs to be shared).
2. **New → Blueprint**, select the `wildflour-resto-os` repository, branch
   `main`. Render reads `render.yaml`.
3. Fill the prompted values (they are stored encrypted and never shown in logs):
   - `DB_HOST`, `DB_USER`, `DB_PASSWORD` — from the TiDB cluster's **Connect**
     dialog. `DB_PORT` (4000) and `DB_NAME` (`wildflour_staging`) are already
     set in `render.yaml`.
   - `DB_SSL_CA` — provider CA PEM (optional: TiDB's CA is publicly trusted, so
     leave it empty and keep `DB_SSL=true`).
   - `ADMIN_EMAIL` — the real administrator address.
   - `ADMIN_PASSWORD` — a strong unique password (leave empty only if you accept
     the seeder printing a generated password once in the service log).
4. Apply the Blueprint and watch the deploy log.

`SESSION_SECRET` is generated by Render; `NODE_ENV=production`,
`NODE_VERSION=22.23.5`, `DB_SSL=true`, `DB_SSL_VERIFY=true`, `DB_PORT=4000` and
`DB_NAME=wildflour_staging` are set by the Blueprint.

### What the start command does on every boot

1. `npm run db:bootstrap` — `database/bootstrap.js`:
   - On a **completely empty** database it loads `database/schema/baseline.sql`
     (the 27-table baseline that migration `001` only verifies). A database with
     some but not all core tables is refused rather than guessed at.
   - Applies only pending migrations (`001`–`013`); already applied files are
     skipped through `schema_migrations`. Nothing is reset or dropped.
   - Seeds the five roles, the 22 permission rows and the first administrator
     **only if they are missing**; an existing password or permission matrix is
     never overwritten.
   - Fails the boot if migrations are still pending afterwards.
2. `node index.js` — binds `0.0.0.0:$PORT`.

Because Render's Free plan has no pre-deploy command, database setup runs at
start; a failed migration fails the deploy instead of serving a half-migrated
app. On an existing database the same command is a no-op (verified locally by
running it twice against a fresh MySQL 8 database).

---

## 5. Security posture on Render

| Control | Status |
|---|---|
| HTTPS | Render terminates TLS; `trust proxy = 1`, HSTS enabled in production |
| Session cookie | `HttpOnly`, `SameSite=Lax`, `Secure` (production), stored in MySQL |
| CSRF | Token on every mutating form/POST |
| Password hashing | bcrypt, 12 rounds |
| SQL injection | Sequelize parameterised queries |
| XSS | CSP (`default-src 'self'`, no inline scripts), escaped Handlebars output |
| RBAC | Server-side `requirePermission` on every module route |
| Secrets | Dashboard env vars only; nothing in Git; health endpoint never echoes errors |
| Stack traces | Rendered 500 page shows a request id only; details stay in logs |

Do not set `NODE_ENV` to anything other than `production` on Render: secure
cookies and HSTS are tied to it, and Render serves HTTPS only.

---

## 6. Verification after deploy

Replace `<url>` with the service URL (`https://wildflour-resto-os.onrender.com`
unless the name was taken).

```bash
curl -i https://<url>/healthz                  # 200 {"status":"ok",...}
curl -i https://<url>/login                    # 200, HSTS + CSP headers
curl -i https://<url>/dashboard                # 302 to /login when signed out
```

Then, in a browser:

- Sign in as the administrator; open `/admin/system`, `/admin/users`,
  `/admin/roles`, `/admin/audit`.
- With one account per role (HR, Inventory, POS, Reservation), confirm the
  permitted modules return 200 and a forbidden module returns 403.
- Confirm `/reports/export.csv` downloads and a receipt page renders.
- Confirm a paid recipe-mapped order deducts stock exactly once and a refund
  restores it once; a paid reservation-linked order completes the booking.
-   Confirm `npm run db:status` equivalent via `/admin/system` shows 13 applied,
  0 pending migrations.

Use a disposable record set for these checks; do not create fake financial
transactions in real business data.

### Data-safety proof for `db:bootstrap`

Executed locally against a clone of the real development database (6 users, 8
employees, 27 menu items, 18 inventory items, 37 audit rows, 7 applied
migrations): running `db:bootstrap` with a **different** `ADMIN_PASSWORD` left
every table count, the 22-row permission-matrix hash and the Admin bcrypt hash
byte-identical. It reported `roles created: 0, permissions created: 0,
administrator: existing, schema already up to date` — it cannot overwrite
credentials or records.

---

## 7. Operations

- **Logs:** Render dashboard → service → Logs (streams also available).
- **Migrations:** run automatically at boot (`npm run db:bootstrap`); for manual
  control use Render Shell on a paid instance: `npm run db:status`,
  `npm run db:bootstrap` (or `npm run db:migrate` on an already-provisioned
  database).
- **Backups:** Render does not back up an external MySQL database. Use the
  provider's snapshots **and** `npm run db:backup` (writes a `.sql` + `.sha256`
  into `backups/`). Because the filesystem is ephemeral, download the dump
  immediately — do not rely on it surviving a restart.
- **Rollback:** redeploy the previous commit (Render keeps the last two deploys
  on Free). Schema changes `001`–`013` are additive; restoring the database
  backup is the safe rollback for migration `007`.
- **Restart:** Render dashboard → Manual Deploy → Restart; sessions survive
  because they live in MySQL.

---

## 8. Known limitations of this target

1. Free instance cold starts (~1 min) break the "instant" POS experience; a paid
   instance removes them.
2. External MySQL adds network latency to every page that queries the database.
3. Render cannot restrict inbound traffic on Free; the app's own authentication
   and RBAC are the only gate.
4. The database is a single node with no HA on the $5 tier — no uptime SLA.
5. Dependency advisories recorded in `docs/known-limitations.md` are unchanged
   by this deployment.
6. `render.yaml` uses `plan: free`; switching to a paid plan is a dashboard
   change and does not require a code change.
