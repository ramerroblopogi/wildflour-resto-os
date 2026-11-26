# Known limitations — final five-role delivery

These are the remaining limits after the Admin, HR, Inventory, POS, Reservation,
Reports and integration work. They are deliberate scope choices or items that
need owner input; none is presented as finished functionality.

1. **No menu or pricing administration UI.** Menu items and categories are
   managed in the database/seed. This avoids changing verified VAT-inclusive
   prices from an unvalidated screen. Changing a price still requires a database
   update and regression testing.
2. **Recipe quantities are never invented.** Recipes come from the existing
   business data. Menu items without a recipe are flagged on the inventory and
   POS pages; they are paid normally and do not deduct stock.
3. **Purchase orders are not a workflow.** Receiving is recorded as a stock-in
   movement with supplier, reference number, quantity and cost. Supplier history
   is derived from those movements. The legacy `purchase_orders` tables remain
   unused rather than presenting a half-built procurement module.
4. **No settings screen.** Operational settings (`tax_rate`,
   `senior_discount_rate`, `pwd_discount_rate`, `inventory_allow_negative`,
   `inventory_expiry_warning_days`, receipt footer) live in the `settings` table
   and are changed by an administrator at database level with audit.
5. **Employee deactivation does not automatically disable the login account.**
   It immediately blocks every operational module through the employee-status
   gate. An Admin may separately deactivate the account in Users & accounts.
6. **Password reset is Admin-driven.** There is no email self-service reset or
   force-change-on-next-login flag. The forgot-password page explains the
   process; Admin sets a new hashed password and shares it privately.
7. **Approvals are single-step Admin.** The creator/capturer cannot approve
   their own discount, but a second Admin is not required by configuration.
8. **Refunds are full-order only.** There is no partial line/item refund. A
   refund records one full reversal, marks payments refunded and restores the
   exact quantities consumed by that sale.
9. **Stock deduction happens at full payment.** Partially paid open orders do
   not deduct stock. Voiding an unpaid order therefore has nothing to reverse.
10. **Negative stock is disabled by default.** Enabling
    `inventory_allow_negative` is an explicit database-level decision; otherwise
    a sale whose recipe exceeds stock is rolled back and no payment is stored.
11. **Reservation completion is payment-driven.** A seated booking is completed
    and its tables released when the linked order is fully paid. There is no
    separate “guest still eating” timer; staff can seat another booking only
    after the table is actually free.
12. **Table utilisation is a live count**, not a time-series occupancy report.
13. **Reports are synchronous and capped.** Movements export up to 500 rows and
    audit export up to 5,000 rows per request. There is no background export
    queue.
14. **No email, SMS, push or printer integration.** Receipts are internal HTML
    snapshots; public booking links are handled by staff-authenticated pages in
    this deployment.
15. **No payroll, accounting, CRM, loyalty or marketing modules.** They were
    explicitly excluded as feature bloat.
16. **Hostinger runtime is not verified.** No account/session/plan metadata is
    available in the project. Managed Node.js requires Business/Cloud/VPS, and
    migrations require SSH/terminal. Do not deploy until the plan is confirmed.
17. **Dependency advisories remain.** P4 reported one critical (`tar` through
    `bcrypt`), one high (`@mapbox/node-pre-gyp`) and moderate issues in `hbs`
    and `sequelize`/`uuid`. Upgrading needs authorization and a full regression.
18. **Historical documentation is retained.** Documents 01–06 describe earlier
    phases and may mention six roles or planned P5/P6 work. This file and
    `07-final-erp-delivery.md` describe the delivered system.
