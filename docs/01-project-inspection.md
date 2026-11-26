# 01 — Existing Project Inspection Report

**Project:** `C:\laragon\www\wildflour_restaurant`
**Framework:** XianFire (custom, MIT, Christian I. Cabrera — Mindoro State University)
**Inspection date:** 25 November 2026
**Scope:** read-only inspection. No files were regenerated, no dependencies installed, no migrations run, no database modified.

---

## 1. Verdict

The project is a **healthy but untouched XianFire scaffold**. It contains exactly the artifacts the framework generator produces:

- working session-based authentication (login / register / logout)
- one Sequelize model (`User`)
- an Express router with 7 routes
- Handlebars-based `.xian` views with a partial include pattern
- Tailwind loaded from a CDN
- a destructive `sync({ force: true })` migration script

There is **no restaurant domain code yet** — no reservations, HR, POS, inventory, roles, or permissions. So the build is additive, not a rewrite: the scaffold's conventions must be preserved and extended.

**Total project files (excluding `node_modules` / `.git`): 21**

---

## 2. File inventory

| Path | Role |
|---|---|
| `index.js` | Application bootstrap: Express app, JSON/urlencoded parsing, static `/public`, session, flash, custom `.xian` view engine, partial registration, mounts `routes/index.js`, listens on `PORT` (default 3000) unless `ELECTRON` is set |
| `package.json` | ESM project (`"type": "module"`), scripts `start` / `xian` / `migrate` / `create:model` / `create:controller` / `route:list` / `route:cache` |
| `migrate.js` | Interactive (inquirer) DB creation + `sequelize.sync({ force: true })` |
| `create.js` | Code generator for models and controllers (not used at runtime) |
| `list-routes.js` | Route introspection utility |
| `route-cache.js` | Generates an in-memory cache middleware + `cacheController` and appends `/api/cache/*` routes (**not yet generated in this project**) |
| `bin/xian.js` | CLI wrapper over npm scripts |
| `models/db.js` | Sequelize instance: MySQL, database `wildflour_restaurant`, user `root`, empty password, host `localhost` |
| `models/userModel.js` | `User` model: `name`, `email`, `password` — all `STRING`, `allowNull: false` |
| `controllers/authController.js` | `loginPage`, `registerPage`, `forgotPasswordPage`, `dashboardPage`, `loginUser`, `registerUser`, `logoutUser` |
| `controllers/homeController.js` | `homePage` → renders `home` |
| `routes/index.js` | All routes, flat, mounted at `/` |
| `views/partials/head.xian` | `<!DOCTYPE html>` … `<head>` with Tailwind CDN, `<title>{{ title }}</title>` (note: does **not** close `</head>`; `footer.xian` closes `</body></html>`) |
| `views/partials/footer.xian` | Footer + closing tags |
| `views/home.xian` | Placeholder landing page ("Welcome to XianFire") |
| `views/login.xian` | Login form (POST `/login`) |
| `views/register.xian` | Register form (POST `/register`) |
| `views/forgotpassword.xian` | Static "coming soon" page |
| `views/dashboard.xian` | Static placeholder dashboard + logout link |
| `public/tailwind.css` | Only the three `@tailwind` directives (no build step, unused — Tailwind comes from CDN) |
| `.vscode/settings.json` | Maps `*.xian` → HTML, disables Copilot/suggestions |

---

## 3. Runtime architecture as it actually works

```
Browser
  │
  ▼
index.js (Express)
  ├─ express.json / express.urlencoded
  ├─ express.static(public)
  ├─ express-session (MemoryStore, secret "xianfire-secret-key")
  ├─ connect-flash  → res.locals.success_msg / error_msg
  ├─ view engine ".xian"
  │    └─ index.js registers EVERY views/partials/*.xian as a Handlebars partial
  │       (flat names, async fs.readFile at boot)
  ├─ GET  /                → homeController.homePage
  ├─ GET  /login           → authController.loginPage
  ├─ POST /login           → authController.loginUser
  ├─ GET  /register        → authController.registerPage
  ├─ POST /register        → authController.registerUser
  ├─ GET  /forgot-password → authController.forgotPasswordPage
  ├─ GET  /dashboard       → authController.dashboardPage
  └─ GET  /logout          → authController.logoutUser
```

Key framework conventions to preserve:

1. **Views are `.xian` files** compiled through `hbs.__express`. They are plain Handlebars — helpers/partials that hbs supports work; `.xian` is only the file extension.
2. **Partials are auto-registered from `views/partials/`** by filename. Because registration is asynchronous at boot, a partial is available to later requests, not necessarily the first one.
3. **Layout = two partials** (`head`, `footer`). There is no layout engine, no `{{{body}}}`, no block helper, no `express-hbs` installed. Every view must open with `{{> head}}` and close with `{{> footer }}`. A sidebar/nav partial must be included explicitly per view.
4. **Controllers are objects of named exports**, imported as `import { x } from "../controllers/xController.js"`; routes are registered inline in `routes/index.js` (no separate route files, no router-per-module yet).
5. **ESM everywhere** (`import` / top-level `await`), so `create.js`-generated code style applies.
6. **Sequelize models** are defined with `sequelize.define(...)` in `models/<Name>.js` and re-export `sequelize`; `sequelize.sync()` is currently called at controllers' module load.
7. **No environment file support** — there is no `dotenv`; the DB URL, session secret and port are hardcoded (`process.env.PORT` aside).

---

## 4. Existing database state

> **CORRECTION (25 Nov 2026, P1):** this section was written without database access. When P1 began, the live database was found to contain **28 tables and 6 seeded users**, not just `Users`. See `05-live-schema-reconciliation.md`. The analysis below is retained as the Phase 1 record; the live-schema document governs implementation.

`models/db.js` targets a MySQL database named `wildflour_restaurant` on `localhost` as `root` with an empty password (Laragon default).

Known with certainty:

- Only one model exists → after `npm run migrate`, the schema contains **exactly one table: `Users`** with `id`, `name`, `email`, `password`, `createdAt`, `updatedAt` (Sequelize timestamps on by default).
- `migrate.js` runs `sequelize.sync({ force: true })`, which **drops and recreates** every table. It is destructive and cannot be used once real data exists.

**Not verifiable in this phase:** whether the database already exists, its charset/collation, MySQL server version, and whether a `Users` table currently exists with data. Reason: `node_modules/` is absent and no `mysql` CLI is on PATH, and the brief forbids installing dependencies or touching the database now.

Read-only verification command for the user to run later (safe, no writes):

```bash
mysql -u root -e "SELECT VERSION(); SHOW DATABASES LIKE 'wildflour_restaurant'; \
  USE wildflour_restaurant; SHOW TABLES; SHOW CREATE TABLE Users\G"
```

### Comparison with the proposed schema

| Concern | Existing | Proposed (doc 02) |
|---|---|---|
| Tables | 1 (`Users`) | 46 across Auth/RBAC, HR, Reservations, POS, Inventory, Audit, Settings |
| Roles | none | `roles`, `permissions`, `role_permissions`, `users.role_id` |
| Employee link | none | `users.employee_id` (unique, nullable) → `employees` |
| Money | none | `DECIMAL(12,2)` everywhere, never float |
| Stock | none | `ingredients.current_stock` + immutable `stock_movements` ledger |
| Idempotency | none | unique keys on `(order_item_id, type, reference_id)` |
| Audit | none | `audit_logs` with before/after JSON |
| Migration strategy | `sync({ force: true })` — destructive | versioned, additive migrations; `sync({ alter: true })` never used in production |
| Auth hardening | plain session, hardcoded secret, no CSRF, no rate limit | secret from env, `httpOnly`/`sameSite` cookies, CSRF token on mutations, login throttling, session store persisted |

**Conclusion:** the existing `Users` table is compatible with the proposed `users` table only by extension — it needs new columns (`role_id`, `employee_id`, `is_active`, `last_login_at`) and a unique index on `email`. Since no production data exists yet, this is a normal additive migration, not a break.

---

## 5. Findings that must be fixed during implementation

Severity: **H** = security/correctness blocker, **M** = should fix before module work, **L** = polish.

| # | Sev | Finding | Consequence | Planned fix (phase) |
|---|---|---|---|---|
| 1 | H | `migrate.js` uses `sync({ force: true })` | Wipes all data on every run | Replace with an idempotent migration runner (P1) |
| 2 | H | Session secret hardcoded; `MemoryStore` | Sessions lost on restart, secret in git | Env-based secret + persistent session store (P1) |
| 3 | H | `loginUser` answers "User not found" / "Incorrect password" | User enumeration | Single generic error + flash + throttle (P1) |
| 4 | H | `dashboardPage` checks only `req.session.userId` inline | Any authenticated user reaches any route; no RBAC | `requireAuth` + `requirePermission` middleware (P1) |
| 5 | H | `registerUser` creates accounts from a public form, no duplicate check, no role | Anyone self-registers into the back office | Public self-registration removed/disabled; accounts created by admin (P1) |
| 6 | H | No CSRF protection on POSTs | Cross-site state change | Session-bound CSRF token (P1) |
| 7 | M | `email` not unique, no validation | Duplicate accounts | Unique index + `express-validator`-style checks (P1) |
| 8 | M | No 404/error handler | Stack traces leak, hangs | Central error + 404 views (P1) |
| 9 | M | `sequelize.sync()` at controller import | Repeated DDL at boot, races | Remove; sync only in explicit migration (P1) |
| 10 | M | `head.xian` never closes `</head>` | Relies on browser recovery | Close tag, add `lang`, charset, meta (P1 UI) |
| 11 | M | Handlebars auto-escapes, but order notes / guest names will be user content | Stored XSS if `{{{ }}}` used | Rule: never triple-stash user content; sanitize receipt HTML (P4) |
| 12 | M | Money/stock must never be `FLOAT` | Rounding errors | `DECIMAL` in all models (P2+) |
| 13 | L | Tailwind from CDN | Offline demo fails; professor may grade offline | Vendor a built stylesheet in `public/` (P1 UI) |
| 14 | L | `public/tailwind.css` unused, `public/` is empty otherwise | Dead file, no design tokens | Replace with compiled brand stylesheet (P1 UI) |
| 15 | L | `views/home.xian` says "Welcome to XianFire" | Not branded | Branded landing/login (P1 UI) |
| 16 | L | No `README`, no env example | Onboarding friction | `docs/` + `.env.example` (P1) |
| 17 | L | No tests, no lint config | QA gap | Jest + Supertest plan (doc 04 §9) |

---

## 6. What is preserved

- XianFire directory layout: `controllers/`, `models/`, `routes/`, `views/`, `views/partials/`, `public/`, `middleware/`.
- `.xian` Handlebars views and the `{{> head}} … {{> footer }}` pattern.
- Named-export controller objects and inline route registration in `routes/index.js`.
- Sequelize + MySQL, ESM, hbs, bcrypt, express-session, connect-flash.
- The existing auth pages/routes will be **restyled and hardened, not deleted**; `/login`, `/register` (repurposed as staff-invite landing), `/forgot-password` keep their URLs.
- `create.js`, `list-routes.js`, `route-cache.js`, `bin/xian.js` are untouched framework tooling.

---

## 7. Phase 1 deliverables index

| Document | Contents |
|---|---|
| `docs/01-project-inspection.md` | this report |
| `docs/02-database-architecture.md` | integrated schema, keys/indexes/constraints, invariants, transactions, POS↔inventory deduction protocol |
| `docs/schema.proposed.sql` | reference DDL (documentation only — **not executed**) |
| `docs/03-brand-and-ui-system.md` | Wildflour branding research, palette, typography, layout, component and screen specs |
| `docs/04-implementation-roadmap.md` | module breakdown, file map, RBAC permission matrix, route map, security/QA plan, phased delivery |

No application file, database row, or dependency was changed in Phase 1.
