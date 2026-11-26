# 06 — P3 HR Management

**Delivered:** 26 November 2026
**Scope:** employee records, attendance, shifts, leave and an HR dashboard — inside the existing XianFire application.
**Out of scope (untouched):** POS, inventory, users/roles administration, payroll.

---

## 1. What already existed

P1/P2 left the following HR-related tables in place but unused by the application:

| Table | Real columns (before P3) | Rows in dev DB |
|---|---|---|
| `employees` | `employee_no` (unique), `first_name`, `last_name`, `email`, `phone`, `address`, `emergency_contact`, `department_id`, `position_id`, `hire_date`, `status` enum(`active`,`inactive`,`on_leave`), `base_rate`, `pay_type`, `notes`, `is_sample_data` | 8 |
| `departments` | `name` (unique), `description` | 4 |
| `positions` | `department_id`, `title`, unique(`department_id`,`title`) | 13 |
| `attendance` | `employee_id`, `work_date`, `time_in`, `time_out`, `status` enum(`present`,`late`,`absent`,`half_day`,`on_leave`), `notes`, `recorded_by` | 0 |
| `shifts` | `employee_id`, `shift_date`, `start_time`, `end_time`, `station`, `status` enum(`scheduled`,`completed`,`absent`,`cancelled`), `notes`, `created_by` | 0 |
| `leave_requests` | `employee_id`, `leave_type` **enum**, `start_date`, `end_date`, `reason`, `status` enum(`pending`,`approved`,`rejected`,`cancelled`), `reviewed_by`, `reviewed_at`, `review_notes` | 0 |

No duplicate employee tables and no parallel user system were created. P3 extends these tables and
adds only two new ones.

## 2. Architecture and relationships

```
users.employee_id  ──(unique, SET NULL)──►  employees.id
                                             │
      departments ◄── department_id ─────────┤
      positions   ◄── position_id ───────────┤
                                             ├──► attendance.employee_id  (CASCADE)
                                             │      └── attendance.shift_id ──► shifts.id (SET NULL)
                                             ├──► shifts.employee_id       (CASCADE)
                                             ├──► leave_requests.employee_id (CASCADE)
                                             │      └── reviewed_by ──► users.id (SET NULL)
                                             └──► employee_status_history.employee_id (CASCADE)
                                                    └── changed_by ──► users.id (SET NULL)

leave_requests.leave_type (VARCHAR) ── code ──► leave_types.code (unique, policy)
```

* `employees` is the single HR record. `users.employee_id` is the only account link; a unique index
  guarantees at most one account per employee and prevents a second “employee” identity.
* Associations are declared in `models/index.js` (`Employee.hasOne(User, as: "account")` and the
  inverse `User.belongsTo(Employee, as: "employee")`), so `req.user.employee` is loaded once per
  request by the existing `loadUser` middleware.
* Attendance, shifts and leave reference the employee directly; deleting an employee is not offered
  by the UI (deactivation preserves history) and the foreign keys cascade only if a row is removed
  outside the application.

## 3. Migration 004

`database/migrations/004-hr-management.js` — additive, guarded, re-runnable (MySQL DDL auto-commits).

| Change | Detail |
|---|---|
| New `leave_types` | `code` unique, `name`, `description`, `is_paid`, `annual_allowance_days` (nullable), `max_days_per_request` (nullable), `requires_approval`, `is_active` |
| New `employee_status_history` | `employee_id`, `from_status`, `to_status`, `reason`, `changed_by`, `effective_date` |
| `employees` | adds `separation_date`, `separation_reason` |
| `attendance` | adds `shift_id` (FK → `shifts`, SET NULL), `late_minutes`, `undertime_minutes`, `worked_minutes`; adds **unique (`employee_id`,`work_date`)** and index (`work_date`,`status`) |
| `shifts` | adds index (`employee_id`,`shift_date`,`start_time`) |
| `leave_requests` | adds `days_count` (backfilled with `DATEDIFF(end,start)+1`), index (`employee_id`,`start_date`,`end_date`), FK `reviewed_by` → `users` (only when no orphan value exists); **widens `leave_type` from ENUM to `VARCHAR(30)`** |
| `users` | unique index on `employee_id` (skipped when one already exists) |
| Seed | the five baseline leave types (`vacation`, `sick`, `emergency`, `unpaid`, `other`) with **NULL allowance and NULL maximum** |
| Settings | `hr_timezone`=`Asia/Manila`, `hr_work_start`=`09:00`, `hr_work_end`=`18:00`, `hr_grace_minutes`=`5`, `hr_week_starts_on`=`1`, `hr_max_shift_minutes`=`720` |
| Permissions | **none added** — the `hr` module rows already existed and already carried the required flags |

Why the ENUM was widened: a fixed ENUM made “configurable leave types” impossible — a newly created
type could not be stored on a request. `VARCHAR(30)` keeps every existing value, keeps the default
`vacation`, and lets the server validate the value against `leave_types`.

Safety behaviour:

* Duplicate checks run before any unique index is added; if duplicates exist the migration **fails
  loudly** instead of deleting data.
* Existing settings are inserted with `INSERT IGNORE`, so a customised value is never overwritten.
* Second run: `applied: []`, `skipped: 4`.
* Dev database backup taken first: `database/backups/wildflour_restaurant_20261126_pre_p3.sql` (70 KB).
* Applied to dev as batch 3; re-running `npm run db:migrate` reports “up to date (4 migrations already applied)”.

## 4. Permissions and role behaviour

The live matrix stores one row per (role, module) with four flags. P3 reuses the **`hr`** module row
that already existed. No role or permission row was created, removed or changed.

| Role | `hr` row | Effective HR access |
|---|---|---|
| Administrator | view/create/update/delete ✓ | everything |
| HR Staff | view/create/update/delete ✓ | everything |
| Manager | view/create/update ✓, delete ✗ | directory, hiring, edits, schedule, approve/reject; **cannot deactivate** |
| Host | no row | self-service only |
| Cashier | no row | self-service only |
| Inventory Staff | no row | self-service only |

A missing row means denied: `requirePermission("hr", action)` returns 403. The HR screens are never
the control — every route repeats the check server-side.

**Self-service is separate from the module permission.** Any signed-in account whose `employee_id`
is set may open `/hr/me`, clock in/out, view its own attendance, schedule and leave, and file its own
leave request. Every other employee-scoped action checks ownership in the service/controller.

Approval authority requires `hr.update` **and** the request must not be the reviewer's own.

## 5. Privacy of contact data

Sensitive fields: `email`, `phone`, `address`, `emergency_contact`, `base_rate`.

| Where | What is shown |
|---|---|
| Directory (`/hr/employees`) | name, employee number, department, position, status, linked-account state only |
| Profile (`/hr/employees/:id`) | sensitive block only for the employee themselves or a role with `hr.update`; otherwise a “Private” notice |
| Attendance / shift / leave lists | names and employee numbers, no contact data |
| Audit | actions and identifiers; payloads pass through the existing audit redaction |

Tests assert that the directory HTML never contains a stored phone number while the profile does.

## 6. Employee management

* Directory with search (name, employee number, email), department/position/status filters and
  windowed pagination (20 per page) — all applied in SQL.
* Create, view, edit, deactivate. `employee_no` is unique; if left blank the server generates
  `WFC-####` from the next table id and retries on a unique collision.
* Validation: required names, email shape, 40-char phone, 160-char emergency contact, valid dates,
  status/pay-type enums, base rate 0–9,999,999.99, department/position existence and
  position↔department consistency.
* Status changes write an `employee_status_history` row with the acting user; reactivating clears the
  separation fields but keeps the history.
* Deactivation sets `status=inactive`, `separation_date` (posted or today, Asia/Manila) and
  `separation_reason`, then audits `employee.deactivate`.
* The UI does not delete employees, and there is no hard-delete route.

## 7. Attendance rules

**Timezone.** Business dates and shift times are wall-clock values in `Asia/Manila` (UTC+08:00, no
DST). Clock instants (`time_in`, `time_out`) are stored as UTC `DATETIME`, matching the MySQL session
(`+00:00`) and every other timestamp in this installation. Conversions use an explicit `+08:00`
offset (`services/hrTime.js`), not the Node process timezone, so results are identical on any host.

| Rule | Implementation |
|---|---|
| One row per employee per business date | unique (`employee_id`,`work_date`) **and** the employee row is locked `FOR UPDATE` before the existence check |
| Clock-in | creates the row with `status` = `late` when `now − scheduled start > grace`, else `present`; stores `late_minutes` |
| Scheduled start | the employee's scheduled/completed shift for that date; otherwise `hr_work_start` |
| Grace | `hr_grace_minutes` (5 by default) |
| Clock-out | requires the row and a clock-in, rejects a second clock-out, stores `worked_minutes` and `undertime_minutes` against the shift end (or `hr_work_end`) |
| Approved leave | blocks a clock-in for a date covered by an approved request |
| Inactive employee | cannot clock in |
| Absence | **derived, never fabricated**: scheduled staff with no clock-in and no approved leave |
| Summaries | daily buckets (scheduled, present, late, half day, absent, on leave, late minutes) and range totals |

No attendance row is inserted for an employee by any background process, and HR cannot fabricate a
row in the UI: there is no “add attendance” form in P3.

## 8. Shift rules

| Rule | Implementation |
|---|---|
| Times | `HH:MM` wall clock in the HR timezone; end must be after start |
| Maximum length | `hr_max_shift_minutes` (720 = 12 h) |
| Overlap | same employee + date, half-open interval `[start,end)`; no overlap allowed |
| Concurrency | the employee row is locked `FOR UPDATE`, then the day's shifts are selected `FOR UPDATE` before the check |
| Adjacent shifts | `13:00` start after a `09:00–13:00` shift is allowed |
| Different employees | may share the same window |
| Status | `scheduled` → `completed` / `absent` / `cancelled`; finished states are terminal |
| Editing | cancelled and finished shifts cannot be rescheduled; the change is audited with before/after times |
| Weekly view | seven-day grid, optional employee filter, previous/next week links |

The schema stores `TIME` without a date, so overnight shifts (`22:00–02:00`) are rejected explicitly
rather than mis-stored. No minimum-rest or maximum-weekly-hours policy is imposed because none was
defined; both are documented as limitations.

## 9. Leave workflow

1. **Types** (`/hr/leave/types`) — code, name, description, annual allowance (nullable), maximum days
   per request (nullable), requires-approval, paid flag, active flag. The paid flag is configuration
   metadata only; no payroll calculation uses it.
2. **Request** — employee selects an active type and an inclusive date range. `days_count` is the
   calendar-day span. Requests overlapping an open (`pending`/`approved`) request for the same
   employee are rejected (409) under a lock on the employee row.
3. **Balance** — only enforced when `annual_allowance_days` is set. The leave year is the calendar
   year of `start_date`; a request spanning a year boundary is counted in full in its start year.
   Approved + pending + requested may not exceed the allowance.
4. **Decision** — only `hr.update`, only from `pending`, never on the reviewer's own request.
   Approval re-checks the allowance. `reviewed_by`, `reviewed_at` and notes are stored.
5. **Cancel** — owner or `hr.update`; only `pending`/`approved`; an ended request cannot be cancelled.
6. **Audit** — `leave.request`, `leave.auto_approve`, `leave.approve`, `leave.reject`, `leave.cancel`.

No company or legal policy is invented: the seeded types carry NULL allowances, so balances are
informational until HR enters a number.

## 10. HR dashboard

`services/hrDashboardService.js` runs live queries only:

* active employees (`employees.status='active'`)
* present today / late today (stored attendance rows for the business date)
* absent today (derived: scheduled, no clock-in, no approved leave)
* employees on approved leave today (distinct employees)
* scheduled shifts today
* upcoming shifts (next 7 days, first 8 shown)
* pending leave requests (count + oldest eight)
* headcount by department (grouped SQL)

Each figure is asserted against an independent query in `tests/p3-hr-dashboard.test.js`.

## 11. Routes

| Method | Path | Guard |
|---|---|---|
| GET | `/hr` | `hr.view` |
| GET | `/hr/me`, `/hr/me/attendance`, `/hr/me/schedule` | signed in + linked employee |
| POST | `/hr/attendance/clock-in`, `/hr/attendance/clock-out` | signed in + linked employee |
| GET | `/hr/employees`, `/hr/employees/:id` | `hr.view` |
| GET | `/hr/employees/new`, POST `/hr/employees` | `hr.create` |
| GET | `/hr/employees/:id/edit`, POST `/hr/employees/:id` | `hr.update` |
| POST | `/hr/employees/:id/deactivate` | `hr.delete` |
| GET | `/hr/attendance` | `hr.view` |
| GET | `/hr/shifts`, `/hr/shifts/schedule` | `hr.view` |
| GET | `/hr/shifts/new`, POST `/hr/shifts` | `hr.create` |
| GET | `/hr/shifts/:id/edit`, POST `/hr/shifts/:id`, POST `/hr/shifts/:id/status`, POST `/hr/shifts/:id/cancel` | `hr.update` |
| GET | `/hr/leave`, `/hr/leave/types`, `/hr/leave/:id` | `hr.view` (detail also allows the owner) |
| GET | `/hr/leave/new`, POST `/hr/leave`, POST `/hr/leave/:id/cancel` | signed in (ownership checked) |
| POST | `/hr/leave/types` | `hr.create` |
| POST | `/hr/leave/types/:id`, POST `/hr/leave/types/:id/deactivate` | `hr.update` |
| POST | `/hr/leave/:id/decision` | `hr.update`, not own request |

All unsafe methods pass through the existing session-bound CSRF check before reaching a controller.

## 12. Files

**Created**

* `database/migrations/004-hr-management.js`
* `models/`: `departmentModel.js`, `positionModel.js`, `attendanceModel.js`, `shiftModel.js`,
  `leaveTypeModel.js`, `leaveRequestModel.js`, `employeeStatusHistoryModel.js`
* `services/`: `hrTime.js`, `hrValidation.js`, `hrScope.js`, `employeeService.js`,
  `attendanceService.js`, `shiftService.js`, `leaveService.js`, `hrDashboardService.js`
* `controllers/`: `hrHelpers.js`, `hrController.js`, `attendanceController.js`,
  `shiftController.js`, `leaveController.js`
* `views/partials/hr-nav.xian`; `views/hr/dashboard.xian`; `views/hr/employees/{index,form,show}.xian`;
  `views/hr/attendance/{index,mine}.xian`; `views/hr/me.xian`;
  `views/hr/shifts/{index,form,schedule,mine}.xian`; `views/hr/leave/{index,form,show,types}.xian`
* `tests/p3-helpers.js` and seven suites: `p3-hr-employees`, `p3-hr-attendance`, `p3-hr-shifts`,
  `p3-hr-leave`, `p3-hr-rbac`, `p3-hr-dashboard`, `p3-hr-migration`
* this document

**Modified**

* `models/index.js` (HR models + associations), `models/employeeModel.js` (separation fields)
* `routes/index.js` (HR route group; existing reservation routes untouched)
* `utils/handlebars.js` (added `formatTime`)
* `views/partials/sidebar.xian` (real HR links + “My HR”), `views/partials/topbar.xian` (phase chip),
  `views/dashboard.xian` (roadmap item marked delivered)
* `docs/00-README.md`, `docs/04-implementation-roadmap.md`

Reservation code (`services/reservationService.js`, `controllers/reservationController.js`,
`views/reservations/*`) was **not** modified, and `restaurant_tables.status` remains real-time floor
state.

## 13. Tests executed

`npm test` (rebuilds only `wildflour_restaurant_test`, then runs Jest with `--runInBand`):

```
Test Suites: 12 passed, 12 total
Tests:       93 passed, 93 total
```

| Phase | Suite | Tests |
|---|---|---|
| P1 | `p1-auth.test.js` | 8 |
| P1 | `p1-infrastructure.test.js` | 4 |
| P1 | `p1-rbac.test.js` | 4 |
| P2 | `p2-concurrency.test.js` | 3 |
| P2 | `p2-reservations-workflows.test.js` | 9 |
| P3 | `p3-hr-employees.test.js` | 10 |
| P3 | `p3-hr-attendance.test.js` | 12 |
| P3 | `p3-hr-shifts.test.js` | 8 |
| P3 | `p3-hr-leave.test.js` | 13 |
| P3 | `p3-hr-rbac.test.js` | 9 |
| P3 | `p3-hr-dashboard.test.js` | 6 |
| P3 | `p3-hr-migration.test.js` | 7 |

What the P3 suites prove, by name:

* **Employees** — HTTP create with audit; missing-field rejection without a write; duplicate employee
  number; status-history row on change; deactivation + second attempt; one account per employee;
  search/filter/pagination; self-service isolation; directory privacy; default separation date.
* **Attendance** — scheduled-shift lateness; duplicate rejection; grace-period presence; clock-out
  worked/undertime; clock-out without clock-in; **two concurrent clock-ins → one row**; derived
  absence; daily summary; unique index present; HTTP clock-in/out; CSRF refusal; inactive employee;
  account without employee link.
* **Shifts** — HTTP create with audit; overlap rejection; adjacent and other-employee allowances;
  invalid time; reschedule-into-overlap leaves the row unchanged; cancel + immutable; **two
  concurrent identical shifts → one row**; weekly grid; non-HR 403.
* **Leave** — seeded types with NULL allowance; HTTP type creation; request with inclusive days;
  overlap rejection; reversed dates; approval with audit and no double approval; self-approval
  refused; rejection with notes; allowance enforcement and balance arithmetic; per-request maximum;
  owner cancellation once; cross-employee read 403; form available without `hr` permission.
* **RBAC** — module access for all six roles; create-page access; `hr.delete` difference between
  Manager and HR Staff; anonymous redirects and CSRF-before-auth refusal; CSRF-less POST writes
  nothing; matrix flags for all six roles and 28 unchanged permission rows; cashier self-service only;
  account without employee link; every HR page renders for HR Staff.
* **Dashboard** — every figure equals an independent query; absent/present/leave classification;
  HTML matches service values; audit rows for clock-in/shift/leave; host denied.
* **Migration** — second run applies nothing; ledger has four migrations once each; all new columns;
  uniqueness guarantees; seeded types keep NULL allowances; settings defaults; no role or permission
  row added.

## 14. Verification record

Development database, before → after (`npm run db:migrate`, batch 3):

| Table | Before | After |
|---|---|---|
| users | 6 | 6 |
| roles | 6 | 6 |
| role_permissions | 42 | 42 |
| employees | 8 | 8 |
| reservations | 0 | 0 |
| restaurant_tables | 12 | 12 |
| guests | 0 | 0 |
| audit_logs | 4 | 4 |
| leave_types | — | 5 (created) |
| employee_status_history | — | 0 (created) |

`leave_requests.leave_type` is `varchar(30)` after the migration; the new attendance and employee
columns exist; `users.employee_id` already had a unique index, so the migration did not add a
duplicate one.

## 15. Implemented vs tested vs verified

| Area | Implemented | Automated test | Verified in dev DB |
|---|---|---|---|
| Employee CRUD, search, filters, pagination | yes | yes (10) | schema applied, no rows written |
| Employment status history | yes | yes | table created |
| Account ↔ employee link (unique) | yes | yes | index pre-existed |
| Attendance clock-in/out, late, undertime | yes | yes (12) | table extended |
| Duplicate attendance prevention | yes (unique + row lock) | yes, incl. concurrency | index created |
| Absence derivation | yes (read-only) | yes | no rows |
| Shift create/edit/cancel, overlap detection | yes | yes (8), incl. concurrency | table indexed |
| Leave types, requests, balance, approve/reject/cancel | yes | yes (13) | leave_types seeded |
| HR dashboard figures | yes (live queries) | yes (6) | n/a (no rows) |
| Six-role permission enforcement | yes | yes (9) | unchanged matrix |
| Audit for HR actions | yes | yes | table unchanged |
| CSRF on HR writes | yes (existing middleware) | yes | n/a |

## 16. Known limitations

1. **Single MySQL instance.** Concurrency safety uses InnoDB row locks (`SELECT … FOR UPDATE`) on the
   employee row plus the affected rows. It is correct on one database server; there is no distributed
   lock, and a read replica must not be used for these writes.
2. **No overnight shifts.** The schema stores `TIME` only, so a shift must end on the same date.
3. **No minimum-rest or weekly-hour rule.** None was configured; only same-day overlap is prevented.
4. **Leave accounting is calendar-day based.** There is no holiday calendar and no half-day request.
5. **Leave allowance is optional.** NULL means “not configured”, so no balance is enforced. The leave
   year is the calendar year of the start date.
6. **Deactivation does not disable the login.** User administration is P6; the profile page warns when
   the linked account is still active. This preserves P1 users exactly as they were.
7. **No attendance correction UI.** `late_minutes`/`undertime_minutes` are computed at clock time; HR
   cannot edit a clock-in/out in P3 (no fabricated corrections).
8. **No department/position administration UI.** The existing tables are read for assignment
   dropdowns; their maintenance remains an admin task.
9. **Self-service clock-in is server-clock based.** There is no geo-fence, device or IP restriction.
10. **No payroll.** `base_rate`, `pay_type` and `is_paid` are stored/configured but not calculated.
11. **Sensitive visibility is role-wide.** A role with `hr.update` sees contact and rate data for all
    employees; there is no per-field permission.

## 17. Not in P3

POS, inventory, receipts, payments, user/role administration, settings screens, reports/exports,
audit viewer, notifications, biometric integration and payroll are untouched.
