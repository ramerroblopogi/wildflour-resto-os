# Production Deployment Checklist — Wildflour Resto OS (five-role ERP)

**Rule:** do not tick a box you have not observed. Do not deploy to Hostinger
until the owner authorizes it separately.

---

## A. Before deployment (local, completed)

- [x] P1–P6 implemented as one five-role ERP delivery.
- [x] Full regression: 20 suites / 173 tests passed on the test database.
- [x] Migrations 006–007 applied to development; `db:status` = 7 applied, 0 pending.
- [x] Development backup taken before migration (`backups/wildflour_restaurant-2026-11-26T15-08-28-632Z.sql`, SHA-256 `9e0ad713…`).
- [x] Existing users, employees, menu items, inventory, recipes, settings and audit rows preserved; manager account moved to Admin.
- [x] Live HTTP pass: 41 page requests across five roles plus the migrated manager account; no 500 or render error.
- [x] Security audit reviewed for the new account, permission, approval and stock controls.
- [x] `.env.production.example` contains placeholders only.
- [x] Deployment ZIP built and SHA-256 recorded outside the archive.

## B. Account and plan

- [ ] Confirm the Hostinger plan includes **Node.js Web Apps** (Business/Cloud)
      or that a VPS will be used.
- [ ] Confirm the Node.js runtime is 20, 22 or 24.
- [ ] Confirm MySQL is 8.0+ (or MariaDB 10.5+) with `SELECT VERSION();`.
- [ ] Confirm the domain/subdomain and document root for the app.
- [ ] Confirm SSH/terminal availability for migrations.

## C. Database

- [ ] Create a dedicated production database and user.
- [ ] Restrict the database user to that database.
- [ ] Record credentials in a password manager, never in the repo.
- [ ] If the database already has data: take a backup and check its SHA-256.
- [ ] `npm run db:status` shows the expected pending migrations.
- [ ] `npm run migrate` completes without error.
- [ ] `npm run db:status` shows 7 applied, 0 pending.
- [ ] `npm run db:seed` creates roles/permissions and the first administrator.
- [ ] Verification queries in `database-migration-inventory.md` §5 pass.

## D. Application

- [ ] Upload the release ZIP; extract into the application root.
- [ ] Confirm `.env` exists on the server, is not inside `public/`, mode `600`.
- [ ] `NODE_ENV=production`, strong `SESSION_SECRET` (≥ 32 chars), `DB_HOST=127.0.0.1`.
- [ ] `DB_LOGGING=false`.
- [ ] `npm ci --omit=dev` completed from `package-lock.json`.
- [ ] Start command is `node index.js`; app status is running.
- [ ] Restart after every environment change.

## E. Network, SSL and headers

- [ ] Domain resolves to the app.
- [ ] Let's Encrypt certificate is valid.
- [ ] Force HTTPS is enabled.
- [ ] `Strict-Transport-Security`, CSP, `X-Frame-Options`, `X-Content-Type-Options` present.
- [ ] Session cookie is `HttpOnly`, `Secure`, `SameSite=Lax`.
- [ ] No mixed-content warnings in the browser console.

## F. Functional sign-off (production, real accounts)

- [ ] Administrator login and logout.
- [ ] Wrong password rejected; lockout after five attempts.
- [ ] Each of the five roles sees only its permitted navigation and receives 403 on forbidden URLs.
- [ ] Admin opens Users & accounts, roles/permissions and the audit log.
- [ ] Admin creates one individual account, resets its password, and signs in with it.
- [ ] Reservations list, detail and status transition.
- [ ] HR directory, attendance and leave pages.
- [ ] Inventory item, stock-in, issue and movement ledger.
- [ ] Inventory staff maps a recipe and the menu item shows the ingredient.
- [ ] Cashier opens a shift with an opening float.
- [ ] Cashier creates an order; totals match the menu price incl. VAT.
- [ ] Cash payment records change; receipt opens and prints.
- [ ] Split payment (cash + GCash reference) settles correctly.
- [ ] Senior/PWD request is blocked until Admin approval; total becomes 80% of net.
- [ ] The capturing account cannot approve its own discount.
- [ ] Paying a reservation-linked order completes the booking and releases its table.
- [ ] Paying a recipe-mapped order reduces stock once; refund restores it once.
- [ ] Admin voids an unpaid order with a reason.
- [ ] Admin refunds a paid order; receipt remains unchanged.
- [ ] Admin dashboard, reports and CSV export load.
- [ ] Shift close shows expected cash and variance.
- [ ] Order history and lookup find the day's orders.
- [ ] Audit rows exist for the above actions.

## G. Operational readiness

- [ ] Production backup exists outside the application directory.
- [ ] Restore has been tested into a separate database.
- [ ] Rollback release archive is stored and identifiable.
- [ ] Error log location and retention are understood.
- [ ] No secrets in logs, docs, archive or repository.
- [ ] `npm audit --omit=dev` reviewed (record advisories before go-live).

## H. Sign-off

| Role | Name | Date | Result |
|---|---|---|---|
| Developer | | | |
| Owner / Admin | | | |
| Witness (optional) | | | |

**Production deployment itself remains pending explicit authorization.**
