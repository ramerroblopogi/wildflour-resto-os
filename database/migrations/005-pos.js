/**
 * 005 — POS core (additive only).
 *
 * The baseline already contained menu_items, menu_categories, pos_orders,
 * pos_order_items, payments and pos_shifts. This migration extends them; it
 * never recreates, truncates or drops an existing table, and it never
 * overwrites a row.
 *
 * Adds to menu_items:
 *   is_taxable (default 1) — every existing price is VAT-inclusive
 *
 * Adds to pos_shifts:
 *   terminal, variance, closed_by
 *   + generated `open_terminal_key` with UNIQUE so at most one shift per
 *     terminal can be open at a time (MySQL allows many NULLs)
 *
 * Adds to pos_orders:
 *   discount_status, discount_reference, discount_holder_name,
 *   discount_approved_by, discount_approved_at, voided_by
 *   + `active_reservation_key` with UNIQUE so one reservation cannot have two
 *     active POS orders (maintained by the POS service because MySQL forbids a
 *     generated column on a cascading foreign-key column)
 *
 * Adds to payments:
 *   paid_at, shift_id, request_key (UNIQUE for idempotent submission)
 *
 * Creates:
 *   pos_receipts             immutable receipt snapshot + unique receipt_no
 *   pos_refunds              refund records with approval + audit fields
 *   pos_document_sequences   per-day order/receipt/refund counters
 *
 * Seeds settings (INSERT IGNORE, never overwrites):
 *   pos_terminal_id, pos_receipt_footer
 *
 * Permissions: no role_permissions row is added. The `pos` module already
 * exists for every role; P4 maps manager approvals/void/refund onto the
 * existing `pos.delete` flag instead of inventing new permissions.
 *
 * MySQL DDL auto-commits, so every step checks first and is re-runnable.
 */

function q(queryInterface) {
  return queryInterface.sequelize;
}

async function tableExists(queryInterface, table) {
  const tables = await queryInterface.showAllTables();
  return tables.some(
    (entry) =>
      (typeof entry === "string" ? entry : entry.table_name)?.toLowerCase() ===
      table.toLowerCase()
  );
}

async function columnExists(queryInterface, table, column) {
  if (!(await tableExists(queryInterface, table))) return false;
  const description = await queryInterface.describeTable(table);
  return Boolean(description[column]);
}

async function indexExists(queryInterface, table, indexName) {
  if (!(await tableExists(queryInterface, table))) return false;
  const rows = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.statistics " +
      "WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?",
    { replacements: [table, indexName], type: "SELECT" }
  );
  return Number(rows[0]?.total || 0) > 0;
}

async function addColumnIfMissing(queryInterface, table, column, definition) {
  if (await columnExists(queryInterface, table, column)) return;
  // TiDB cannot add a column and a foreign key on it in one ALTER (Error 1072),
  // so the constraint is a separate statement. MySQL accepts both forms.
  const { references, onDelete, onUpdate, ...columnDefinition } = definition;
  await queryInterface.addColumn(table, column, columnDefinition);
  if (!references) return;
  const name = `${table}_${column}_foreign_idx`;
  const [existing] = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
      "WHERE constraint_schema = DATABASE() AND table_name = ? AND constraint_name = ?",
    { replacements: [table, name], type: "SELECT" }
  );
  if (Number(existing[0]?.total || 0) > 0) return;
  await queryInterface.addConstraint(table, {
    fields: [column],
    type: "foreign key",
    name,
    references: {
      table: references.model || references.table,
      field: references.key || references.field,
    },
    onDelete,
    onUpdate,
  });
}

async function addIndexIfMissing(queryInterface, table, fields, options = {}) {
  const name =
    options.name ||
    `${table}_${fields.join("_")}`.replace(/[^A-Za-z0-9_]/g, "").slice(0, 60);
  if (await indexExists(queryInterface, table, name)) return;
  await queryInterface.addIndex(table, fields, { ...options, name });
}

async function foreignKeyExists(queryInterface, table, constraintName) {
  if (!(await tableExists(queryInterface, table))) return false;
  const rows = await q(queryInterface).query(
    "SELECT COUNT(*) AS total FROM information_schema.table_constraints " +
      "WHERE constraint_schema = DATABASE() AND table_name = ? " +
      "AND constraint_name = ? AND constraint_type = 'FOREIGN KEY'",
    { replacements: [table, constraintName], type: "SELECT" }
  );
  return Number(rows[0]?.total || 0) > 0;
}

async function addForeignKeyIfMissing(
  queryInterface,
  table,
  constraintName,
  { fields, references, onDelete = "SET NULL", onUpdate = "CASCADE" }
) {
  if (await foreignKeyExists(queryInterface, table, constraintName)) return;
  await queryInterface.addConstraint(table, {
    fields,
    type: "foreign key",
    name: constraintName,
    references,
    onDelete,
    onUpdate,
  });
}

async function addOpenTerminalUniqueIndex(queryInterface) {
  const name = "pos_shifts_open_terminal_unique";
  if (await indexExists(queryInterface, "pos_shifts", name)) return;
  await q(queryInterface).query(
    `ALTER TABLE \`pos_shifts\` ADD UNIQUE INDEX \`${name}\` ` +
      "((CASE WHEN `status` = 'open' THEN `terminal` ELSE NULL END))"
  );
}

export async function up({ queryInterface, DataTypes }) {
  /* ── 1. menu_items.is_taxable ──────────────────────────────────────────── */
  await addColumnIfMissing(queryInterface, "menu_items", "is_taxable", {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  });
  // The line snapshot keeps the tax treatment that applied at the time of sale.
  await addColumnIfMissing(queryInterface, "pos_order_items", "is_taxable", {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  });

  /* ── 2. pos_shifts: terminal, variance, closer, one-open-per-terminal ──── */
  await addColumnIfMissing(queryInterface, "pos_shifts", "terminal", {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: "POS-1",
  });
  await addColumnIfMissing(queryInterface, "pos_shifts", "variance", {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "pos_shifts", "closed_by", {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: "users", key: "id" },
    onDelete: "SET NULL",
    onUpdate: "CASCADE",
  });

  await addForeignKeyIfMissing(
    queryInterface,
    "pos_shifts",
    "pos_shifts_closed_by_foreign",
    {
      fields: ["closed_by"],
      references: { table: "users", field: "id" },
    }
  );

  // At most one open shift per terminal, enforced by the database. A UNIQUE
  // index over the expression "the terminal only while the shift is open" does
  // the same job as the stored generated column it replaces: closed shifts all
  // evaluate to NULL and NULLs never collide. The expression form is required
  // because TiDB rejects adding a generated column through ALTER TABLE, while
  // MySQL 8.0.13+ and TiDB both support expression indexes.
  await addOpenTerminalUniqueIndex(queryInterface);
  await addIndexIfMissing(queryInterface, "pos_shifts", ["terminal", "status"], {
    name: "pos_shifts_terminal_status",
  });

  /* ── 3. pos_orders: discount approval + void actor + reservation guard ── */
  await addColumnIfMissing(queryInterface, "pos_orders", "discount_status", {
    type: DataTypes.ENUM("not_required", "pending", "approved", "rejected"),
    allowNull: false,
    defaultValue: "not_required",
  });
  await addColumnIfMissing(queryInterface, "pos_orders", "discount_reference", {
    type: DataTypes.STRING(80),
    allowNull: true,
  });
  await addColumnIfMissing(
    queryInterface,
    "pos_orders",
    "discount_holder_name",
    { type: DataTypes.STRING(120), allowNull: true }
  );
  await addColumnIfMissing(queryInterface, "pos_orders", "discount_approved_by", {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: "users", key: "id" },
    onDelete: "SET NULL",
    onUpdate: "CASCADE",
  });
  await addColumnIfMissing(queryInterface, "pos_orders", "discount_approved_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "pos_orders", "voided_by", {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: "users", key: "id" },
    onDelete: "SET NULL",
    onUpdate: "CASCADE",
  });

  await addForeignKeyIfMissing(
    queryInterface,
    "pos_orders",
    "pos_orders_discount_approved_by_foreign",
    {
      fields: ["discount_approved_by"],
      references: { table: "users", field: "id" },
    }
  );
  await addForeignKeyIfMissing(
    queryInterface,
    "pos_orders",
    "pos_orders_voided_by_foreign",
    {
      fields: ["voided_by"],
      references: { table: "users", field: "id" },
    }
  );

  // One active order per reservation. `reservation_id` is a cascading foreign
  // key, so MySQL refuses to build a generated column from it. This plain
  // column is written by services/posService.js and cleared on void/refund; the
  // UNIQUE index is the concurrency guard, and historical orders keep
  // reservation_id untouched.
  await addColumnIfMissing(queryInterface, "pos_orders", "active_reservation_key", {
    type: DataTypes.INTEGER,
    allowNull: true,
  });
  await addIndexIfMissing(queryInterface, "pos_orders", ["active_reservation_key"], {
    name: "pos_orders_active_reservation_unique",
    unique: true,
  });

  /* ── 4. payments: paid_at, shift, idempotency key ──────────────────────── */
  await addColumnIfMissing(queryInterface, "payments", "paid_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "payments", "shift_id", {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: "pos_shifts", key: "id" },
    onDelete: "SET NULL",
    onUpdate: "CASCADE",
  });
  await addColumnIfMissing(queryInterface, "payments", "request_key", {
    type: DataTypes.CHAR(64),
    allowNull: true,
  });

  await addForeignKeyIfMissing(queryInterface, "payments", "payments_shift_id_foreign", {
    fields: ["shift_id"],
    references: { table: "pos_shifts", field: "id" },
  });
  await addIndexIfMissing(queryInterface, "payments", ["request_key"], {
    name: "payments_request_key_unique",
    unique: true,
  });
  await addIndexIfMissing(queryInterface, "payments", ["shift_id", "method"], {
    name: "payments_shift_method",
  });

  /* ── 5. pos_receipts ───────────────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "pos_receipts"))) {
    await queryInterface.createTable("pos_receipts", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      receipt_no: { type: DataTypes.STRING(30), allowNull: false },
      order_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "pos_orders", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      order_no: { type: DataTypes.STRING(30), allowNull: false },
      cashier_name: { type: DataTypes.STRING(160), allowNull: true },
      order_type: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "dine_in" },
      table_label: { type: DataTypes.STRING(30), allowNull: true },
      guest_label: { type: DataTypes.STRING(120), allowNull: true },
      subtotal: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
      discount_type: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "none" },
      discount_reference: { type: DataTypes.STRING(80), allowNull: true },
      discount_amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
      tax_rate: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
      tax_amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
      service_charge: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
      total: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
      amount_tendered: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
      change_due: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
      payment_summary: { type: DataTypes.STRING(255), allowNull: true },
      lines: { type: DataTypes.JSON, allowNull: false },
      payments: { type: DataTypes.JSON, allowNull: false },
      issued_by: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "users", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      issued_at: { type: DataTypes.DATE, allowNull: false },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, "pos_receipts", ["receipt_no"], {
    name: "pos_receipts_receipt_no_unique",
    unique: true,
  });
  await addIndexIfMissing(queryInterface, "pos_receipts", ["order_id"], {
    name: "pos_receipts_order_id_unique",
    unique: true,
  });

  /* ── 6. pos_refunds ────────────────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "pos_refunds"))) {
    await queryInterface.createTable("pos_refunds", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      refund_no: { type: DataTypes.STRING(30), allowNull: false },
      order_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "pos_orders", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      payment_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "payments", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      method: {
        type: DataTypes.ENUM("cash", "gcash", "maya", "bank_transfer", "card_external"),
        allowNull: false,
        defaultValue: "cash",
      },
      amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      reason: { type: DataTypes.STRING(255), allowNull: false },
      status: {
        type: DataTypes.ENUM("pending", "approved", "rejected", "processed"),
        allowNull: false,
        defaultValue: "processed",
      },
      requested_by: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "users", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      approved_by: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "users", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      approved_at: { type: DataTypes.DATE, allowNull: true },
      processed_at: { type: DataTypes.DATE, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, "pos_refunds", ["refund_no"], {
    name: "pos_refunds_refund_no_unique",
    unique: true,
  });
  await addIndexIfMissing(queryInterface, "pos_refunds", ["order_id"], {
    name: "pos_refunds_order_id",
  });

  /* ── 7. pos_document_sequences ─────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "pos_document_sequences"))) {
    await queryInterface.createTable("pos_document_sequences", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      scope: { type: DataTypes.STRING(20), allowNull: false },
      business_date: { type: DataTypes.DATEONLY, allowNull: false },
      last_value: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(
    queryInterface,
    "pos_document_sequences",
    ["scope", "business_date"],
    { name: "pos_document_sequences_scope_date_unique", unique: true }
  );

  /* ── 8. settings (never overwrite an existing value) ───────────────────── */
  if (await tableExists(queryInterface, "settings")) {
    await q(queryInterface).query(
      "INSERT IGNORE INTO `settings` (`key`, `value`, `group`, `label`, `type`, `created_at`, `updated_at`) VALUES " +
        "('pos_terminal_id', 'POS-1', 'pos', 'Terminal identifier used for cashier shifts', 'text', NOW(), NOW()), " +
        "('pos_receipt_footer', 'Thank you for dining with Wildflour. This is an internal sales receipt, not an official BIR invoice.', 'pos', 'Printed at the bottom of every internal receipt', 'textarea', NOW(), NOW())"
    );
  }
}

export async function down({ queryInterface }) {
  for (const table of ["pos_receipts", "pos_refunds", "pos_document_sequences"]) {
    if (!(await tableExists(queryInterface, table))) continue;
    const rows = await q(queryInterface).query(
      `SELECT COUNT(*) AS total FROM \`${table}\``,
      { type: "SELECT" }
    );
    if (Number(rows[0]?.total || 0) > 0) {
      throw new Error(
        `Refusing to roll back 005 while ${table} still contains rows; export them first.`
      );
    }
  }

  const counts = await q(queryInterface).query(
    "SELECT (SELECT COUNT(*) FROM `pos_orders`) AS orders, " +
      "(SELECT COUNT(*) FROM `payments`) AS payments, " +
      "(SELECT COUNT(*) FROM `pos_shifts`) AS shifts",
    { type: "SELECT" }
  );
  if (
    Number(counts[0]?.orders || 0) ||
    Number(counts[0]?.payments || 0) ||
    Number(counts[0]?.shifts || 0)
  ) {
    throw new Error(
      "Refusing to roll back 005 while POS orders, payments or shifts exist."
    );
  }

  for (const [table, constraint] of [
    ["pos_orders", "pos_orders_discount_approved_by_foreign"],
    ["pos_orders", "pos_orders_voided_by_foreign"],
    ["pos_shifts", "pos_shifts_closed_by_foreign"],
    ["payments", "payments_shift_id_foreign"],
  ]) {
    if (await foreignKeyExists(queryInterface, table, constraint)) {
      await queryInterface.removeConstraint(table, constraint);
    }
  }

  for (const [table, index] of [
    ["pos_orders", "pos_orders_active_reservation_unique"],
    ["pos_shifts", "pos_shifts_open_terminal_unique"],
    ["pos_shifts", "pos_shifts_terminal_status"],
    ["payments", "payments_request_key_unique"],
    ["payments", "payments_shift_method"],
    ["pos_receipts", "pos_receipts_receipt_no_unique"],
    ["pos_receipts", "pos_receipts_order_id_unique"],
    ["pos_refunds", "pos_refunds_refund_no_unique"],
    ["pos_refunds", "pos_refunds_order_id"],
    ["pos_document_sequences", "pos_document_sequences_scope_date_unique"],
  ]) {
    if (await indexExists(queryInterface, table, index)) {
      await queryInterface.removeIndex(table, index);
    }
  }

  for (const [table, column] of [
    ["pos_orders", "active_reservation_key"],
    ["pos_orders", "discount_status"],
    ["pos_orders", "discount_reference"],
    ["pos_orders", "discount_holder_name"],
    ["pos_orders", "discount_approved_by"],
    ["pos_orders", "discount_approved_at"],
    ["pos_orders", "voided_by"],
    ["pos_shifts", "open_terminal_key"],
    ["pos_shifts", "terminal"],
    ["pos_shifts", "variance"],
    ["pos_shifts", "closed_by"],
    ["payments", "paid_at"],
    ["payments", "shift_id"],
    ["payments", "request_key"],
    ["menu_items", "is_taxable"],
    ["pos_order_items", "is_taxable"],
  ]) {
    if (await columnExists(queryInterface, table, column)) {
      await queryInterface.removeColumn(table, column);
    }
  }

  for (const table of ["pos_receipts", "pos_refunds", "pos_document_sequences"]) {
    if (await tableExists(queryInterface, table)) {
      await queryInterface.dropTable(table);
    }
  }
}
