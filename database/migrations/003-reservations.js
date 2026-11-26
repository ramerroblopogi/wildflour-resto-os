/**
 * 003 — Reservation management (additive only).
 *
 * Creates:
 *   guests                       reusable guest profiles
 *   reservation_tables           combined-table assignment (junction)
 *   reservation_status_history   auditable status timeline
 *
 * Adds to reservations:
 *   guest_id, source, public_token_hash, public_token_expires_at,
 *   submission_key, seated_at, completed_at, rejected_at
 *   + 'rejected' to the status enum
 *
 * Backfills:
 *   existing reservations → guests, reservation_tables, initial history
 *   reservation settings  → buffer, pending-blocking, public limits
 *
 * No table, column or row is dropped. MySQL DDL auto-commits, so every step
 * checks first and can be re-run.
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
  // TiDB rejects `ADD <col>, ADD CONSTRAINT ... FOREIGN KEY (<col>)` in a single
  // ALTER (Error 1072, the column is not visible yet inside the same statement),
  // so the column and its foreign key are issued as separate statements.
  // MySQL accepts both forms, and the constraint keeps Sequelize's name.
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

async function hasRejectedStatus(queryInterface) {
  const rows = await q(queryInterface).query(
    "SHOW COLUMNS FROM `reservations` LIKE 'status'",
    { type: "SELECT" }
  );
  return String(rows[0]?.Type || "").toLowerCase().includes("'rejected'");
}

function normalizePhone(value) {
  if (!value) return null;
  const digits = String(value).replace(/\D/g, "");
  return digits || null;
}

export async function up({ queryInterface, DataTypes, sequelize }) {
  /* ── 1. guests ─────────────────────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "guests"))) {
    await queryInterface.createTable("guests", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      name: { type: DataTypes.STRING(120), allowNull: false },
      email: { type: DataTypes.STRING(160), allowNull: true },
      phone: { type: DataTypes.STRING(40), allowNull: true },
      notes: { type: DataTypes.TEXT, allowNull: true },
      created_by: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "users", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, "guests", ["phone"]);
  await addIndexIfMissing(queryInterface, "guests", ["email"]);
  await addIndexIfMissing(queryInterface, "guests", ["name"]);

  /* ── 2. reservations: additive columns ─────────────────────────────────── */
  await addColumnIfMissing(queryInterface, "reservations", "guest_id", {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: "guests", key: "id" },
    onDelete: "SET NULL",
    onUpdate: "CASCADE",
  });
  await addColumnIfMissing(queryInterface, "reservations", "source", {
    type: DataTypes.ENUM("staff", "public"),
    allowNull: false,
    defaultValue: "staff",
  });
  await addColumnIfMissing(queryInterface, "reservations", "public_token_hash", {
    type: DataTypes.CHAR(64),
    allowNull: true,
  });
  await addColumnIfMissing(
    queryInterface,
    "reservations",
    "public_token_expires_at",
    { type: DataTypes.DATE, allowNull: true }
  );
  await addColumnIfMissing(queryInterface, "reservations", "submission_key", {
    type: DataTypes.CHAR(64),
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "reservations", "seated_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "reservations", "completed_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, "reservations", "rejected_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });

  await addIndexIfMissing(queryInterface, "reservations", ["guest_id"], {
    name: "reservations_guest_id",
  });
  await addIndexIfMissing(
    queryInterface,
    "reservations",
    ["public_token_hash"],
    { name: "reservations_public_token_hash", unique: true }
  );
  await addIndexIfMissing(queryInterface, "reservations", ["submission_key"], {
    name: "reservations_submission_key",
    unique: true,
  });
  await addIndexIfMissing(
    queryInterface,
    "reservations",
    ["reservation_date", "status"],
    { name: "reservations_date_status" }
  );
  await addIndexIfMissing(queryInterface, "reservations", ["source"], {
    name: "reservations_source",
  });

  if (!(await hasRejectedStatus(queryInterface))) {
    await q(queryInterface).query(
      "ALTER TABLE `reservations` MODIFY COLUMN `status` " +
        "ENUM('pending','confirmed','seated','completed','cancelled','no_show','rejected') " +
        "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending'"
    );
  }

  /* ── 3. reservation_tables ─────────────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "reservation_tables"))) {
    await queryInterface.createTable("reservation_tables", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      reservation_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "reservations", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      table_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "restaurant_tables", key: "id" },
        onDelete: "RESTRICT",
        onUpdate: "CASCADE",
      },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(
    queryInterface,
    "reservation_tables",
    ["reservation_id", "table_id"],
    { name: "reservation_tables_reservation_table", unique: true }
  );
  await addIndexIfMissing(queryInterface, "reservation_tables", ["table_id"], {
    name: "reservation_tables_table_id",
  });

  /* ── 4. reservation_status_history ─────────────────────────────────────── */
  if (!(await tableExists(queryInterface, "reservation_status_history"))) {
    await queryInterface.createTable("reservation_status_history", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      reservation_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "reservations", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      from_status: { type: DataTypes.STRING(20), allowNull: true },
      to_status: { type: DataTypes.STRING(20), allowNull: false },
      changed_by: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "users", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      reason: { type: DataTypes.STRING(255), allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(
    queryInterface,
    "reservation_status_history",
    ["reservation_id", "created_at"],
    { name: "reservation_history_reservation_created" }
  );

  /* ── 5. backfill existing reservations ─────────────────────────────────── */
  if (await columnExists(queryInterface, "reservations", "guest_id")) {
    const [legacyRows] = await sequelize.query(
      "SELECT id, guest_name, guest_email, guest_phone, table_id, status, created_by " +
        "FROM `reservations` WHERE `guest_id` IS NULL"
    );

    for (const row of legacyRows) {
      if (!row.guest_name) continue;
      const email = row.guest_email ? String(row.guest_email).toLowerCase() : null;
      const phone = normalizePhone(row.guest_phone);

      let guestId = null;
      if (email || phone) {
        const [matches] = await sequelize.query(
          "SELECT id FROM `guests` WHERE (? IS NOT NULL AND email = ?) OR (? IS NOT NULL AND phone = ?) LIMIT 1",
          { replacements: [email, email, phone, phone] }
        );
        guestId = matches[0]?.id ?? null;
      }

      if (!guestId) {
        const [created] = await sequelize.query(
          "INSERT INTO `guests` (name, email, phone, created_by, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, NOW(), NOW())",
          {
            replacements: [
              row.guest_name,
              email,
              phone,
              row.created_by ?? null,
            ],
          }
        );
        guestId = created;
      }

      await sequelize.query(
        "UPDATE `reservations` SET `guest_id` = ? WHERE `id` = ?",
        { replacements: [guestId, row.id] }
      );
    }
  }

  if (await columnExists(queryInterface, "reservations", "source")) {
    await sequelize.query(
      "UPDATE `reservations` SET `source` = 'staff' WHERE `source` IS NULL"
    );
  }

  if (await tableExists(queryInterface, "reservation_tables")) {
    await sequelize.query(
      "INSERT IGNORE INTO `reservation_tables` (reservation_id, table_id, created_at, updated_at) " +
        "SELECT id, table_id, NOW(), NOW() FROM `reservations` WHERE table_id IS NOT NULL"
    );
  }

  if (await tableExists(queryInterface, "reservation_status_history")) {
    await sequelize.query(
      "INSERT INTO `reservation_status_history` " +
        "(reservation_id, from_status, to_status, changed_by, reason, created_at, updated_at) " +
        "SELECT r.id, NULL, r.status, r.created_by, 'Backfilled from existing reservation', r.created_at, NOW() " +
        "FROM `reservations` r WHERE NOT EXISTS (" +
        "SELECT 1 FROM `reservation_status_history` h WHERE h.reservation_id = r.id)"
    );
  }

  /* ── 6. reservation settings (never overwrite existing values) ──────────── */
  if (await tableExists(queryInterface, "settings")) {
    await sequelize.query(
      "INSERT IGNORE INTO `settings` (`key`, `value`, `group`, `label`, `type`, `created_at`, `updated_at`) VALUES " +
        "('reservation_buffer_minutes', '15', 'reservations', 'Buffer between reservations (minutes)', 'number', NOW(), NOW()), " +
        "('reservation_block_pending', 'true', 'reservations', 'Pending requests block tables', 'boolean', NOW(), NOW()), " +
        "('reservation_public_enabled', 'true', 'reservations', 'Public booking enabled', 'boolean', NOW(), NOW()), " +
        "('reservation_public_rate_limit', '5', 'reservations', 'Public booking attempts per window', 'number', NOW(), NOW()), " +
        "('reservation_public_rate_window_minutes', '15', 'reservations', 'Public rate-limit window (minutes)', 'number', NOW(), NOW()), " +
        "('reservation_lookup_rate_limit', '10', 'reservations', 'Status lookups per window', 'number', NOW(), NOW())"
    );
  }
}

export async function down({ queryInterface }) {
  const [rejected] = await queryInterface.sequelize.query(
    "SELECT COUNT(*) AS total FROM `reservations` WHERE `status` = 'rejected'"
  );
  if (Number(rejected[0]?.total || 0) > 0) {
    throw new Error(
      "Refusing to roll back 003 while rejected reservations exist; reassign them first."
    );
  }

  if (await tableExists(queryInterface, "reservation_status_history")) {
    await queryInterface.dropTable("reservation_status_history");
  }
  if (await tableExists(queryInterface, "reservation_tables")) {
    await queryInterface.dropTable("reservation_tables");
  }

  for (const column of [
    "rejected_at",
    "completed_at",
    "seated_at",
    "submission_key",
    "public_token_expires_at",
    "public_token_hash",
    "source",
    "guest_id",
  ]) {
    if (await columnExists(queryInterface, "reservations", column)) {
      await queryInterface.removeColumn("reservations", column);
    }
  }

  if (await hasRejectedStatus(queryInterface)) {
    await queryInterface.sequelize.query(
      "ALTER TABLE `reservations` MODIFY COLUMN `status` " +
        "ENUM('pending','confirmed','seated','completed','cancelled','no_show') " +
        "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending'"
    );
  }

  if (await tableExists(queryInterface, "guests")) {
    await queryInterface.dropTable("guests");
  }
}
