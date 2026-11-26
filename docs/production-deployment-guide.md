# Production Deployment Guide — Wildflour Resto OS (five-role ERP)

**Target:** Hostinger, Node.js web app + MySQL
**Application entry point:** `index.js`
**Runtime:** Node.js 20, 22 or 24 (18 also runs; 20+ recommended)
**Database:** MySQL 8.0+ (Hostinger managed MySQL)
**Build step:** none required — `.xian` views, CSS and JS are served as-is

> This guide prepares deployment. It does **not** log in to Hostinger, upload
> files, run production migrations or modify DNS/SSL. Those actions require the
> owner's explicit authorization.

---

## 1. What runs where

| Component | Where | Notes |
|---|---|---|
| Express application | Hostinger Node.js Web App process | Long-lived process, managed by hPanel |
| MySQL database | Hostinger MySQL | Sessions, audit, reservations, HR, POS |
| Static assets | Served by Express from `public/` | No CDN or build step needed |
| Sessions | MySQL `sessions` table | Survives process restarts |
| Scheduled jobs | None | No queue, worker or cron required |
| Uploads | None | `public/uploads/` is unused |

PHP is **not** used. A plan without Node.js support cannot run this application.

---

## 2. Hostinger plan requirement (verified 26 Nov 2026)

Hostinger documents managed Node.js Web Apps on:

- Business Web Hosting / Unlimited
- Cloud Startup / Professional / Enterprise / Enterprise Plus
- VPS and dedicated servers (manual CLI setup instead of hPanel)

Supported Node.js versions: **18, 20, 22, 24**. Express is a supported
framework preset. Only MySQL databases are offered on shared/managed plans.

**Action before deployment:** open hPanel → Websites → Add Website → Deploy Web
App → Node.js Web App. If the option is absent, the current plan does not
support Node.js; upgrade to Business/Cloud or use a VPS. Do not convert the app
to PHP to fit a plan — that would break the approved architecture.

---

## 3. Server requirements

| Requirement | Minimum | How to verify |
|---|---|---|
| Node.js | 18 LTS (20/22/24 supported) | hPanel deployment settings |
| MySQL | 8.0+ (or MariaDB 10.5+ equivalent) | `SELECT VERSION();` |
| Memory | 512 MB free | Cloud Startup or higher recommended |
| Disk | ~150 MB app + DB growth | Package is small; `node_modules` ~60 MB |
| HTTPS | Required | hPanel SSL (Let's Encrypt) |
| Persistent process | Required | Node.js Web App manager |

No PHP extensions, ImageMagick, Redis, queue worker or cron are required. PDF
generation is not used; receipts print from the browser.

---

## 4. Production database

1. hPanel → Databases → MySQL Databases → create database and user.
2. Grant the user all privileges on that database only.
3. Record host `127.0.0.1`, port `3306`, database name, user, password.
4. Do **not** reuse the development database or import development rows.

Hostinger requires `127.0.0.1` for Node.js apps; `localhost` can resolve to
`::1` and produce `Access denied for user …@'::1'`.

---

## 5. Environment configuration

Copy `.env.production.example` to `.env` in the application root on the server
and fill in:

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | Yes | Must be `production` (enables secure cookies, HSTS, trusted proxy) |
| `PORT` | Usually supplied | Hostinger sets it; the app falls back to 3000 |
| `SESSION_SECRET` | Yes | ≥ 32 random chars; changing it signs everyone out |
| `DB_HOST` | Yes | `127.0.0.1` |
| `DB_PORT` | Yes | `3306` |
| `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Yes | Production database only |
| `DB_LOGGING` | Yes | `false` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | First deploy | Used by `npm run db:seed`; empty password generates one printed once |

- Keep `.env` out of the web root and out of any archive.
- File permissions: `.env` `600`, application files `644`, directories `755`.
- Never place real credentials in `.env.production.example`, documentation, chat
  or source control.

---

## 6. Deployment package structure

The release archive contains only runtime files:

```
index.js
package.json
package-lock.json
config/ controllers/ database/ middleware/ models/ public/ routes/ services/ utils/ views/
docs/ (operations documentation)
.env.production.example
```

Excluded: `.env`, `node_modules/`, `backups/`, `tests/`, `coverage/`, logs,
temporary scripts, browser artifacts, `tmp-*`, `.vscode/`, `dist/`.

The archive is uploaded through hPanel's Node.js app "Upload archive" flow, or
extracted into the application root. `npm ci --omit=dev` (or hPanel's dependency
install) provides runtime packages. `package-lock.json` is included so installs
are reproducible.

---

## 7. Install and configure

```bash
# In the application root on the server
npm ci --omit=dev

# Confirm environment loading and DB connectivity
npm run db:status
```

If the environment is brand new (an empty MySQL database):

```bash
npm run db:status      # should list 001–007 as pending
npm run db:bootstrap   # loads database/schema/baseline.sql, then 001–007, then seeds
npm run db:status      # 7 applied, 0 pending
```

`db:bootstrap` is idempotent: on a database that already has the baseline it
skips the dump, applies only pending migrations and never overwrites existing
accounts, passwords or the permission matrix. Use `npm run migrate` +
`npm run db:seed` only on a database whose baseline schema already exists.

If the database already exists with data, **back it up first** (§9).

Hostinger settings:

| Setting | Value |
|---|---|
| Framework preset | Express (or Other) |
| Node.js version | 20, 22 or 24 |
| Build command | `npm ci --omit=dev` (or leave empty if dependencies are installed) |
| Start command / entry file | `node index.js` / `index.js` |
| Output directory | leave empty (server app) |
| Environment variables | mirror `.env` in hPanel if the panel does not read the file |

Restart the app from hPanel after changing environment variables.

---

## 8. Domain, SSL and proxy

1. Point the domain/subdomain to the Hostinger app in hPanel.
2. Issue Let's Encrypt SSL and enable **Force HTTPS**.
3. The app sets `trust proxy = 1` in production, sends HSTS, and marks the
   session cookie `Secure`, so HTTPS must terminate at the Hostinger proxy.
4. Do not disable HTTPS: secure cookies will not be sent over plain HTTP and
   login will fail by design.

---

## 9. Backup procedure

**Application-level (portable, no `mysqldump` needed):**

```bash
npm run db:backup
# backups/<database>-<UTC timestamp>.sql + .sha256
```

**Hostinger-native (SSH / hPanel terminal, if available):**

```bash
mysqldump --single-transaction --routines --triggers \
  -h 127.0.0.1 -u DB_USER -p DB_NAME > backup-$(date +%Y%m%d-%H%M).sql
sha256sum backup-*.sql
```

Store backups outside the application directory and keep at least one copy off
the server. Test a restore into a separate database before relying on it.

---

## 10. Migration procedure (production)

1. Announce a maintenance window; stop the Node app.
2. Take a backup (§9) and record its SHA-256.
3. `npm run db:status` — confirm exactly 005 is pending.
4. `npm run migrate`.
5. `npm run db:status` — 5 applied, 0 pending.
6. Run the verification checklist in `database-migration-inventory.md` §5.
7. Restart the app and perform the post-deployment checks (§12).

Never run `database/testSetup.js` in production: it refuses names that do not end
in `_test`, but it should never be invoked there at all.

---

## 11. Rollback

**Code rollback:** re-upload the previous release archive, run
`npm ci --omit=dev` if dependencies changed, restart the app.

**Database rollback:** prefer restoring the pre-deployment backup:

```bash
mysql -h 127.0.0.1 -u DB_USER -p DB_NAME < backup-before-deploy.sql
```

`npm run db:rollback` is available but 005 refuses to roll back while POS orders,
payments, shifts, receipts, refunds or counters exist — this is intentional, to
protect sales history. Do not delete financial rows to force a rollback.

Because P1–P4 migrations are additive, the previous application release can run
against a 005 database; rolling the schema back is only necessary for a full
restore.

---

## 12. Post-deployment checks

- [ ] `https://<domain>/login` loads over HTTPS with a valid certificate.
- [ ] Response headers include CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options`.
- [ ] Administrator can sign in; wrong password is rejected and audited.
- [ ] `/dashboard` shows live counts, not placeholders.
- [ ] `/dashboard`, `/reservations`, `/hr`, `/inventory`, `/pos`, `/reports`, `/admin/users` load for permitted roles and 403 for others.
- [ ] Exactly five roles exist: Admin, HR Staff, Inventory Staff, POS Staff, Reservation Staff.
- [ ] Cashier opens a shift, creates an order, records cash, prints a receipt.
- [ ] Admin approves a Senior/PWD discount, then payment succeeds; self-approval is refused.
- [ ] Admin voids an unpaid order; refunds a paid one; receipt remains.
- [ ] A paid recipe-mapped order deducts inventory once; refund restores it once.
- [ ] A paid reservation-linked order completes the booking and frees the table.
- [ ] Admin creates an account, edits role permissions and sees the audit entry.
- [ ] Shift closes with expected cash and variance.
- [ ] Cookies are `HttpOnly`, `Secure`, `SameSite=Lax`.
- [ ] `logs`/process output shows no stack traces or secret values.
- [ ] Restarting the app keeps sessions (MySQL store) and the shift state.
- [ ] `npm run db:status` still reports 0 pending.
- [ ] Backup file exists outside the app directory and its checksum matches.

---

## 13. Known deployment constraints

- One Node process handles all sessions; the MySQL store allows horizontal
  scaling, but no shared cache is used.
- Static assets are served by Express; Hostinger's proxy may add its own caching.
- `public/` must remain readable by the Node process; `.env` must not be inside
  `public/`.
- No background jobs exist, so no cron/queue configuration is required.
- Browser printing is the receipt mechanism; no direct thermal-printer driver.
- Hostinger's managed Node.js plans have process limits; this app needs one
  long-lived process. See `hostinger-compatibility.md`.
