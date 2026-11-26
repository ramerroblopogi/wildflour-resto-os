# Security Audit — five-role ERP (P1–P6)

> **Update 26 November 2026 (P5/P6):** the active role model is now exactly five
> roles with 22 permission rows (`administrator`, `hr_staff`, `inventory_staff`,
> `cashier`, `host`). The retired `manager` role's approvals moved to Admin.
> New controls added in this delivery: individual-account management with
> self-deactivation and last-admin guards, editable non-Admin permission matrix
> with Admin locked, bcrypt password reset, inactive-employee route gate,
> self-approval block on discounts, exactly-once POS stock deduction/reversal,
> and report/export module-ownership checks. Final regression: 20 suites / 173
> tests. Later sections of this document describe the P1–P4 audit and are kept as
> the phase record where they say “six roles” or “manager”.

**Date:** 26 November 2026
**Scope:** authentication, sessions, CSRF, RBAC, input handling, SQL, XSS, file
handling, secrets, audit logging, error handling, production configuration.
**Method:** source review of P1–P4 plus the automated suites
(`p1-auth`, `p1-infrastructure`, `p1-rbac`, `p2-*`, `p3-hr-rbac`,
`p4-pos-rbac`) and a real-browser pass. No penetration test or dependency CVE
scan was performed.

**Result:** no critical or high-severity issue found in the implemented scope.
Residual risks are listed in §4.

---

## 1. Controls verified

### Authentication

- Passwords hashed with bcrypt, cost 12 (`config.auth.bcryptRounds`).
- Five failed attempts lock the account for 15 minutes; both the lock and the
  failure are audited.
- Unknown emails compare against a dummy hash to reduce timing differences and
  return the same generic error as a wrong password.
- Inactive accounts cannot sign in; the session is destroyed if an account is
  deactivated mid-session (`loadUser`).
- Session ID is regenerated on login (`req.session.regenerate`), preventing
  session fixation.
- Public self-registration is disabled; `/register` records the attempt and
  returns 403.
- `returnTo` is restricted to same-origin paths (`/…`, not `//…`).
- `GET /logout` is only a confirmation page; the mutation is `POST /logout`
  with CSRF.

### Sessions and cookies

- Stored server-side in MySQL (`sessions`), not in the cookie.
- Cookie `HttpOnly`, `SameSite=Lax`, `Secure` in production, 8-hour lifetime.
- Expired sessions are pruned at boot.
- Session secret must be ≥ 32 characters in production or the app refuses to
  start.

### CSRF

- One token per session issued by `middleware/csrf.js`.
- Every unsafe method (`POST`, `PUT`, `PATCH`, `DELETE`) is checked before
  routing, via `_csrf` or `X-CSRF-Token`.
- Token comparison is constant-time.
- A missing/invalid token returns 403 and no write occurs (tested for HR and POS).

### Authorization

- Every protected route has `requireAuth` + `requirePermission(module, action)`.
- Hiding a navigation link is never the control; direct URL access is tested for
  all six roles.
- P4 reuses the existing POS matrix:
  - administrator/manager: view, create, update, delete
  - cashier: view, create, update — no approvals/void/refund
  - host: view, create
  - inventory staff: view only
  - HR staff: no POS access
- Separation of duties: a cashier can request a Senior/PWD discount, but only a
  role with `pos.delete` (manager/administrator) can approve it, void an order
  or refund it. Tests assert the cashier receives 403 on all three.
- Managers/administrators without an employee record can approve/void/refund
  (they have no till), but cannot record a sale — the service rejects it.

### SQL injection

- All ORM queries use Sequelize parameter binding.
- The few raw queries use `replacements`; identifiers are constants in code, not
  user input.
- A real bug found during this pass — `last_value` is a reserved MySQL 8.4
  keyword — was fixed by quoting it; no interpolation was introduced.
- `LIKE` search terms are bound parameters; `%`/`_` are not escaped, so a user
  can widen their own search only, not alter the statement.

### XSS / output encoding

- Handlebars escapes `{{…}}` by default; no triple-stash output is used in POS.
- CSP: `default-src 'self'; script-src 'self'; object-src 'none';
  frame-ancestors 'none'; base-uri 'self'`. No inline scripts or inline event
  handlers; all behaviour is in `/js/app.js` and `/js/pos.js`.
- User-controlled values in POS are rendered as text, not HTML
  (`textContent` in `pos.js`).
- `X-Frame-Options: DENY` plus `frame-ancestors 'none'` prevent clickjacking.

### Input validation

- Server-side validation is authoritative: menu IDs must exist and be active,
  quantities are integers 1–99, cart ≤ 50 lines, order type is an enum, payment
  methods are an enum, amounts are finite and bounded, reasons ≥ 5 characters,
  discount ID 4–80 characters with a holder name.
- Money is computed and rounded in integer centavos on the server; the browser
  total is a preview only.
- Unknown or inactive menu items, unavailable tables and non-seated reservations
  are rejected inside the transaction.

### File handling

- P1–P4 add no uploads, downloads or file writes from user input.
- Receipts are rendered HTML from database rows, not user files.
- `public/uploads/` exists but is unused.

### Sensitive information

- No raw card number, CVV or gateway payload is accepted or stored. External
  card payments store a reference number only.
- Audit metadata masks discount IDs and payment references (`maskReference`).
- Secrets live only in `.env`, which is git-ignored; `.env.production.example`
  contains placeholders only.
- Error pages do not expose stack traces; 500 responses log server-side with a
  request ID and return a generic message.
- `X-Powered-By` is disabled.

### Audit logging

Recorded with actor, action, module, entity, description, metadata and IP:
login success/failure/lock/inactive, logout, reservation changes, HR changes,
POS order create, discount request/approve/reject, payment record, void, refund,
shift open/close. Audit write failures never break the request (logged instead).

### Production configuration

- `NODE_ENV=production` enables `trust proxy = 1`, HSTS (1 year, include
  subdomains) and secure cookies.
- `DB_LOGGING=false`; production errors are generic.
- The app fails fast if `SESSION_SECRET` is shorter than 32 characters.

---

## 2. Findings fixed during P4

| # | Finding | Resolution |
|---|---|---|
| 1 | `last_value` reserved-word SQL error | Backticked the column in the sequence service |
| 2 | A generated column could not reference a cascading FK column | Replaced with an application-maintained unique guard (`active_reservation_key`) |
| 3 | Duplicate payment request race | Unique index + catch/return-existing path |
| 4 | Discount approval bypass via direct POST | Route requires `pos.delete`; service also refuses non-pending orders |
| 5 | Receipt could be overwritten after refund | `order_id` UNIQUE + insert-only snapshot; tested |
| 6 | Payment after discount request | Service blocks payment while `discount_status = pending` |

---

## 3. Permission matrix evidence

Automated tests assert all six roles across `/pos`, `/pos/orders/new`,
`/pos/orders`, `/pos/orders/:id`, discount approval, void and refund, plus CSRF
and anonymous redirects. The matrix row count stays 28; no permission row was
invented for P4.

---

## 4. Residual risks and accepted limitations

| Risk | Severity | Note |
|---|---|---|
| No MFA for administrators | Medium | Out of P1–P4 scope; enable at the hosting/reverse-proxy layer if required |
| No password-change or reset UI | Medium | P6 admin scope; reset is currently an operational task |
| Password hashes readable by DB administrators | Low | Standard for MySQL-backed apps; restrict DB access |
| No per-route rate limit on POS POSTs | Low | Auth + CSRF + terminal/shift checks required; login is rate-limited |
| Full discount ID visible to POS roles on the order page | Low | Needed to verify the physical ID; audited and masked in logs |
| No audit-log viewer yet | Low | P6 scope; rows are written correctly |
| `search` uses unescaped `%` wildcards | Low | Only broadens the caller's own result set |
| Receipt is not a BIR/ATP invoice | Informational | Clearly labelled internal; tax fields are stored for future reporting |
| Single Node process assumption | Low | Sessions are in MySQL; no in-memory business state |
| Dependency vulnerabilities not scanned | Unknown | Run `npm audit` in the deployment pipeline; keep lockfile pinned |

No secret values are reproduced in this report.
