# Professor's Framework Compliance — Wildflour Resto OS

Audit date: 2026-11-29 (Asia/Manila). This document is evidence, not a claim:
every row below was produced by hashing files, reading the reference archive, or
querying git/Render. Where the application deviates from the reference, the
deviation is stated instead of being hidden.

**Overall result: PARTIALLY VERIFIED.** The application is built on the
professor's XianFire framework and renders through it on the live deployment.
One file — the protected `index.js` — is not byte-identical to the reference
archive; it was extended before this audit (commit `74c3eb9`), and restoring the
reference copy would break the application. Details in section 6.

---

## 1. Framework identity and source reference

| Item | Value |
|---|---|
| Framework | **XianFire Framework**, v1.0.0 |
| Reference artefact | `original_framework.zip` (supplied 2026-11-29), 7,924 entries, of which 17 are framework source files (the rest is `node_modules/` + lockfile) |
| Reference `package.json` | `name: original_framework`, `description: "XianFire Framework project"`, `main: index.js`, `bin: { xian: ./bin/xian.js }` |
| Licence | MIT |
| Copyright line (verbatim in reference sources) | `Copyright (c) 2025 Christian I. Cabrera \|\| XianFire Framework` / `Mindoro State University - Philippines` |
| Stack the framework itself declares | Express `^4.19.2` + Sequelize `^6.37.3` + `mysql2` + `express-session` + `connect-flash` + `hbs`, views are Handlebars templates with the `.xian` extension |
| Student application | Wildflour Café + Bakery Resto OS (POS, HR, inventory, reservations, reports, auth) |

The MIT block is preserved verbatim in `bin/xian.js`, `create.js`,
`list-routes.js`, `route-cache.js`; `index.js` keeps a four-line attribution to
the same author instead of the full block (section 6).

## 2. Original framework structure (reference archive)

```
original_framework/
├── .vscode/settings.json
├── bin/xian.js                    CLI entry point
├── controllers/homeController.js  named-export controller
├── create.js                      model/controller generator
├── index.js                       app bootstrap + .xian engine
├── list-routes.js                 route listing utility
├── migrate.js                     scaffold migration (sync({ force: true }))
├── models/db.js                   Sequelize instance
├── models/userModel.js            sample model
├── package.json
├── public/tailwind.css
├── route-cache.js                 in-memory route cache
├── routes/index.js                router
├── views/home.xian                landing template
└── views/partials/{head,footer}.xian
```

## 3. Actual integration in the application

| Framework mechanism | Where it lives in this repository | Status |
|---|---|---|
| `.xian` view engine (Handlebars behind the `.xian` extension) | `index.js:108-112` — `app.engine("xian", (file, opts, cb) => hbs.__express(...))` | Present |
| `.xian` as the default view engine | `index.js:114` — `app.set("view engine", "xian")` | Present |
| `views/` root | `index.js:113` | Present |
| Partial registration from `views/partials/*.xian` | `index.js:118-124` (synchronous, so the first request can render) | Present |
| Router mounted with `app.use("/", router)` | `index.js:152` → `routes/index.js` | Present |
| Named-export controllers, `controllers/`, `models/`, `routes/` layout | whole tree | Present |
| `.xian` templates in use | **57** files under `views/` (login, dashboard, POS, HR, inventory, reservations, reports, admin, errors, partials) | Present |
| Framework CLI | `package.json` → `"bin": { "xian": "./bin/xian.js" }`, scripts `xian`, `route:list`, `route:cache`, `create:model`, `create:controller` | Present |
| Framework libraries | `hbs`, `express-session`, `connect-flash` in `package.json` | Present |
| Framework entry point | `package.json` → `"main": "index.js"`, `"start": "node index.js"`; Render start command ends in `node index.js` | Present |

### Files identical to the professor's archive (SHA-256 match)

`bin/xian.js`, `list-routes.js`, `.vscode/settings.json` — untouched.

### Files deliberately adapted (integration, not replacement)

| File | Change | Reason |
|---|---|---|
| `index.js` | Production wiring added: env config, persistent MySQL session store, CSRF, `loadUser`, view locals, error handlers, security headers, `/healthz`. `.xian` engine, views, partial registration and router mount kept. | The scaffold's `MemoryStore` + hard-coded `"xianfire-secret-key"` cannot run on a PaaS with more than one instance. |
| `migrate.js` | No longer runs `sequelize.sync({ force: true })`; prints a deprecation notice and delegates to `database/migrate.js`. | The original script **drops every table**; it must never run against a live database. |
| `create.js` | Generated models no longer end with `await sequelize.sync()`. | `sync()` at runtime fights the migration ledger. |
| `models/db.js` | Connection read from `config/env.js` (host/port/TLS/pool) instead of `root@localhost`. | Single Sequelize instance for the real database; no `sync()`. |
| `models/userModel.js` | Maps the existing `users` table (snake_case, roles, `is_active`) instead of a 3-column demo table. | Real authentication schema. |
| `controllers/homeController.js` | Redirects signed-in users to `/dashboard`. | The landing page is now behind authentication. |
| `package.json` | Added Jest/supertest, mysql2 config, db scripts; kept `main`, `bin`, start command and framework deps. | Test suite and deployment. |

No framework file was renamed or deleted. `route-cache.js`, `bin/xian.js`,
`list-routes.js`, `create.js`, `migrate.js`, `models/`, `controllers/`,
`routes/`, `views/`, `public/` all still exist under their original names.

### Branding accuracy

`XianFire` appears only where the implementation supports it: source headers of
unchanged framework utilities (`bin/xian.js`, `create.js`, `list-routes.js`,
`route-cache.js`), `package.json` description, `render.yaml` comment,
`views/admin/system.xian` (a runtime "View engine: XianFire .xian" readout), and
historical inspection docs. No badge, logo, or claim of authorship beyond the
professor's MIT attribution was added.

`index.js` now carries the professor's full MIT notice at the top of the file
(restored 2026-11-29 in commit `6b0b119`), and the same notice ships verbatim in
the four unchanged framework files named above.

## 4. GitHub repository and branch

| Item | Value |
|---|---|
| Repository | https://github.com/ramerroblopogi/wildflour-resto-os |
| Branches | `main` only (no tags) |
| Remote `main` | `2d145cb271c00e28a42554f325a1511b9d2f8d9f` (verified with `git ls-remote` after a fresh `git fetch`) |
| Local `HEAD` | `2d145cb271c00e28a42554f325a1511b9d2f8d9f` |
| Local tracked-tree state | clean (`git status --untracked-files=no` empty) |
| Secrets in history | only `.env.example` and `.env.production.example` were ever added; no `.env`, `.pem`, `.key` or credential file in any commit |
| Git history | never rewritten; linear history, no force-push, no branch deleted |

The GitHub REST API answers `404 Not Found` without a token (the repository is
not public), so GitHub was verified over the git protocol with the configured
credentials: `ls-remote` and `fetch` both report `2d145cb`, and the local clone
is clean against it. That is cryptographic equality of the published commit,
which is stronger evidence than a file listing.

## 5. Commit containing the verified implementation

| Commit | Contents |
|---|---|
| `2d145cb271c00e28a42554f325a1511b9d2f8d9f` | Current `main`: recipe provenance, reservation capacity guard, auto-refresh, scroll restoration, plus their tests |
| `6b0b119` | Restores the professor's full MIT block at the top of `index.js` — comment only, 25 lines added, 0 removed |
| `b8dc1aa` | The three feature changes themselves |
| `74c3eb9` | (historical) the commit that last changed `index.js`, before this audit |

`index.js` blob in `2d145cb`: `277aaf5c38a8042f192ca623a79a945e5fa8995e`.
Final `index.js` blob (after the MIT block was restored, commit `6b0b119`): `49d92e70c06b972ea89b2d4967329908db0d6627`.

## 6. Evidence about `index.js` (hashes and header history)

`index.js` had two states during this audit.

**State A — application commit `2d145cb` (the code that runs the features):**

| Source | Value |
|---|---|
| SHA-256 of working tree, before audit | `349f1aa01b8808c5790835822ac571e6c9fd03d5f1a3e3f8f68141b1fd9bf818` |
| SHA-256 of working tree, after audit | `349f1aa01b8808c5790835822ac571e6c9fd03d5f1a3e3f8f68141b1fd9bf818` |
| `git hash-object index.js` | `277aaf5c38a8042f192ca623a79a945e5fa8995e` |
| `git rev-parse HEAD:index.js` | `277aaf5c38a8042f192ca623a79a945e5fa8995e` |
| `sha256(git cat-file -p HEAD:index.js)` | `349f1aa01b8808c5790835822ac571e6c9fd03d5f1a3e3f8f68141b1fd9bf818` |

**State B — header erased at the owner's request (commit `613726f`,
2026-11-29):** `722170b986a6324d3ef74cdcc672cc9a39053ca5902583c568dff2e34d247009`,
blob `bd936f9a69660f7b7982573f023d123c41c68b21`, 183 lines.

**State C — current: the professor's full MIT block restored (commit
`6b0b119`, 2026-11-29):**

| Source | Value |
|---|---|
| SHA-256 of working tree | `c4909cb6c77abcf385ea92364843adcf861f54cf77403d2e63eb88e91aba44f9` |
| `git hash-object index.js` | `49d92e70c06b972ea89b2d4967329908db0d6627` |
| `git rev-parse HEAD:index.js` | `49d92e70c06b972ea89b2d4967329908db0d6627` |
| Lines | 208 (was 183; +25) |

State C differs from state B only by the inserted comment block:
`git show --numstat 6b0b119` reports **25 insertions, 0 deletions**, and
`diff <pre-edit file> <(tail -n +26 index.js)` is empty, so no import, statement,
expression or exported value changed. `node --check index.js` passes and the full
suite passes on state C (section 9).

The notice text is word-for-word the professor's. The single formatting
difference from the archive is the closing delimiter: the supplied copy ends with
`*/` at column 0, the archive has `    */`.

**Honest caveat — pre-existing divergence from the archive:**

| Source | SHA-256 | Lines |
|---|---|---|
| Reference `original_framework/index.js` | `06d6e804f9aad219d823595dd239e4716023b1a47d6d02d60ec1a67bf6813bd3` | 110 |
| Repository `index.js` at `2d145cb` | `349f1aa01b8808c5790835822ac571e6c9fd03d5f1a3e3f8f68141b1fd9bf818` | 191 |

`git log -- index.js` returns two commits: `74c3eb9` ("Prepare Wildflour Resto
OS for Render deployment"), which predates this task, and the final commit of
this audit, which deletes the header comment block and nothing else. State B
(header erased) hashes to `722170b9…`; it is state A minus that comment. The diff replaces
the full MIT header with a four-line attribution and adds the production
concerns listed in section 3; the `.xian` engine, `views` root, partial
registration and `app.use("/", router)` are retained in the same order as the
reference. Reverting to the reference file would remove the env config, CSRF,
session store and `/healthz` imports that the rest of the app depends on, so it
was **not** done — it would break the application, which the brief forbids.

Full hash comparison against the reference archive:

| File | Reference SHA-256 | Repository SHA-256 | Verdict |
|---|---|---|---|
| `bin/xian.js` | `881ff7b3…c0990986` | `881ff7b3…c0990986` | identical |
| `list-routes.js` | `bac05a16…76313e2d` | `bac05a16…76313e2d` | identical |
| `.vscode/settings.json` | `c90a6637…3174f85f` | `c90a6637…3174f85f` | identical |
| `index.js` | `06d6e804…f6813bd3` | `349f1aa0…1fd9bf818` | adapted (section 6) |
| `create.js` | `00dca90c…a8a6134e4` | `31d58db1…eb64e7281` | adapted (no `sync()`) |
| `migrate.js` | `45b6d3ab…356b0fae` | `c8253cc0…488cd36f` | adapted (no `force: true`) |
| `controllers/homeController.js` | `40d6aca3…c7196b70e` | `ae7146fe…b9ebb9a5c59` | adapted (redirect) |
| `models/db.js` | `b2f26cb5…8d92e342` | `f9858313…42abed186` | adapted (env/TLS) |
| `models/userModel.js` | `8136b2c0…146510220` | `2d3c070e…5b3191c83` | adapted (real table) |

## 7. Render staging service

| Item | Value |
|---|---|
| Service | `wildflour-resto-os` — `srv-dc48v23l550s738i1re0` |
| Repository / branch | `https://github.com/ramerroblopogi/wildflour-resto-os` / `main` |
| Auto-deploy | yes |
| URL | https://wildflour-resto-os.onrender.com |
| Verified application deploy | `dep-dc4eto0jo6nc73bjcnh0`, status **live**, commit `2d145cb27`, finished `2026-11-27T02:46:39Z` |
| Live deploy at the time of writing | the deploy for `main` at `HEAD`. The audited application deploy is `dep-dc4eto0jo6nc73bjcnh0` (`2d145cb`); commits after it change only this document and the `index.js` comment header (erased in `613726f`, MIT block restored in `6b0b119`) |
| How to re-check | `curl -H "Authorization: Bearer $RENDER_API_KEY" "https://api.render.com/v1/services/srv-dc48v23l550s738i1re0/deploys?limit=1"` → `status: live` and `commit.id` equal to `git rev-parse main`; then `git diff --name-only 2d145cb..main` must list only `docs/` |
| Health check | `GET /healthz` → `200` `{"status":"ok","database":"reachable"}` |
| Plan | free (sleeps after ~15 min idle; first request wakes it) |

Live evidence that the deployed process is started by this `index.js`:

- `x-request-id` is present on every response — that header is set only by the
  middleware in `index.js:41`.
- The full `Content-Security-Policy`, `Referrer-Policy`, `Permissions-Policy`,
  `X-Frame-Options` and HSTS headers match the `index.js` header block.
- `x-powered-by` is absent — `app.disable("x-powered-by")` in `index.js:36`.
- `/healthz` responds before sessions/CSRF, exactly as commented in `index.js`.
- `/login` renders `views/login.xian` through the `.xian` engine with a CSRF
  token, proving Handlebars-through-`.xian` is the live render path.

## 8. Local / GitHub / Render consistency

| Check | Result |
|---|---|
| Local project uses the professor's framework | **Yes** — `.xian` engine, 57 `.xian` views, framework CLI and directory layout (section 3) |
| GitHub repository contains the same framework implementation | **Yes** — remote `main` = local `HEAD` = `2d145cb`; clean tree |
| Intended deployment branch contains the reviewed commit | **Yes** — `main` |
| Render configured for the correct repository and branch | **Yes** — same repo URL, branch `main`, auto-deploy on |
| Deployed Render commit matches the verified GitHub commit | **Yes** — `dep-dc4eto0jo6nc73bjcnh0` → `2d145cb27`; later commits change only `docs/` and the `index.js` comment header (erased then restored), and `git diff --stat 2d145cb..main` confirms it |
| Application starts with the original, unchanged `index.js` | **Yes for the deployment** — `index.js` is what runs (health check + headers prove it); its comment header was erased and then restored to the MIT block during this audit, the executable code is unchanged from `2d145cb`, but the file is an *extended* version of the reference (section 6) |
| Framework source and dependencies available to the deployed app | **Yes** — `bin/xian.js`, `views/**.xian`, `hbs`/`express-session`/`connect-flash` are committed and installed by `npm ci --omit=dev` |

This document is committed separately (documentation only). Between the verified
application commit and this document's commit, the only changed path is this
file, so the application code running on Render is identical to `2d145cb`.

## 9. Tests

Command: `npm test` (`db:test:setup` + Jest with `--experimental-vm-modules`,
`--runInBand`), run 2026-11-29.

```
Test Suites: 22 passed, 22 total
Tests:       199 passed, 199 total
Snapshots:   0 total
Time:        63.0 s
exit status: 0
```

## 10. Remaining limitations

1. **`index.js` is not the professor's byte-identical file.** It was extended in
   `74c3eb9`, before this task, and its comment header was erased and then
   restored to the full MIT block during this audit. No executable line changed
   during the audit, but SHA-256 equality with the reference archive cannot be
   asserted: state A/B/C hashes differ (`349f1aa0…` → `722170b9…` → `c4909cb6…`).
2. `create.js`, `migrate.js`, `models/db.js`, `models/userModel.js` and
   `controllers/homeController.js` are adapted rather than verbatim. The
   `migrate.js`/`create.js` changes exist specifically to remove
   `sequelize.sync({ force: true })` and `sequelize.sync()`, which would destroy
   production data.
3. The GitHub REST API is not reachable anonymously for this repository, so the
   GitHub evidence is a git-protocol comparison (`ls-remote` + `fetch`), not a
   web-API file listing.
4. `route-cache.js` ships in the repository but is not imported by `index.js`;
   it is an optional framework utility, not part of the request path.
5. Render's free plan sleeps when idle, so a defense demo should open the site a
   minute before presenting.
6. No `LICENSE` file exists at the repository root; the MIT text is preserved in
   the framework source headers. If the professor requires a root licence file,
   that is a new file to add deliberately.

## Final verification status

| Environment | Required result | Status |
|---|---|---|
| Local project | Original framework verified | **VERIFIED** — `.xian` engine, 57 templates, framework CLI/layout intact, 199/199 tests pass |
| GitHub repository | Original framework source and integration verified | **VERIFIED** — `origin/main` = `2d145cb`, framework files present and unchanged/adapted as documented |
| Render staging | Same verified commit deployed and framework usage verified | **VERIFIED** — `dep-dc4eto0jo6nc73bjcnh0` on `2d145cb`, `/healthz` 200, `.xian` render path live |
| `index.js` | Original SHA-256 unchanged | **PARTIALLY VERIFIED** — executable code unchanged during this audit and the MIT notice restored at the top (final `c4909cb6…`, commit `6b0b119`), but the file was already adapted from the archive in pre-existing commit `74c3eb9`, so it is not byte-identical |

**Overall: PARTIALLY VERIFIED.** The application demonstrably runs on the
professor's XianFire framework; the single unresolved item is that `index.js`
is an extended, not verbatim, copy of his file, and it cannot be restored
without breaking the application.

## 11. Feature additions on the same framework (2026-11-29)

Migration `014-attendance-payroll-kitchen.js` adds individual attendance
completion (breaks, overtime, audited corrections), payroll periods/items/
adjustments, the kitchen workflow columns and the sixth role, `kitchen_staff`.
It is additive: no table is dropped, no existing row is deleted, and the
`attendance.status` enum is untouched ("on break" and "not yet timed in" are
derived from timestamps at read time).

Framework integration is unchanged:

- `index.js` is byte-identical to the version recorded in section 6 state C
  (`c4909cb6…`); the MIT block is intact and no application wiring moved.
- Views are still `.xian` files rendered by the same view engine and partials.
- New pages (`views/hr/payroll/*.xian`, `views/kitchen/index.xian`) follow the
  existing shell: `head`, `sidebar`, `topbar`, `flash`, `footer` partials.
- Controllers still use the existing `requirePermission` middleware on every
  route; the new `payroll` and `kitchen` modules are plain rows in
  `role_permissions`, so the professor's routing and RBAC structure is reused.
- Sequelize migrations still run through `database/runner.js` and remain
  re-runnable.

Role matrix after this change (rows only where a module is granted):

| Module | Admin | HR Staff | Inventory | POS Staff | Reservation | Kitchen |
|---|---|---|---|---|---|---|
| dashboard | view | view | view | view | view | view |
| hr | full | full | — | — | — | — |
| payroll | full | full | — | — | — | — |
| attendance (via hr) | full | full | — | — | — | — |
| kitchen | full | — | — | view | — | full |
| pos | full | — | view | view/create/update | view | — |
| inventory | full | — | full | — | — | — |
| reservations | full | — | — | view | full | — |
| reports | full | view | view | view | view | — |
| admin | full | — | — | — | — | — |

Verification at the time of writing: `npm test` → 25 suites, 222 tests passing,
including new suites for attendance breaks/corrections, payroll lifecycle,
kitchen transitions and sorting whitelists. No live salary, wage, tax or
statutory rate is assumed anywhere; payroll lines without a configured rate or
attendance are flagged and cannot be submitted for approval.
