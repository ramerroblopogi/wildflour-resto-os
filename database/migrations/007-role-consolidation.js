/**
 * 007 — Five-role consolidation (data migration, no schema change).
 *
 * Final active roles:
 *   administrator   Admin
 *   hr_staff        HR Staff
 *   inventory_staff Inventory Staff
 *   cashier         POS Staff
 *   host            Reservation Staff
 *
 * The separate `manager` role is retired. Existing manager accounts are moved
 * to `administrator` (never deleted), so their audit history and employee link
 * stay intact and the approval duties now live with Admin.
 *
 * Slugs for host and cashier are preserved because routes, tests and historical
 * audit rows refer to them; only the display names change.
 *
 * Role permissions are rewritten to the approved least-privilege matrix:
 *   administrator    all seven modules, full
 *   hr_staff         dashboard view, HR full, reports view
 *   inventory_staff  dashboard view, inventory full, POS view, reports view
 *   cashier          dashboard view, POS view/create/update, reservations view,
 *                    reports view
 *   host             dashboard view, POS view, reservations full, reports view
 * Manager-only approvals/void/refund therefore move to `pos.delete` on Admin.
 *
 * Re-runnable: names are set by value, user moves are idempotent, and the
 * permission rows are replaced with the same deterministic matrix.
 */

const MATRIX = {
  administrator: {
    admin: [1, 1, 1, 1],
    dashboard: [1, 1, 1, 1],
    hr: [1, 1, 1, 1],
    inventory: [1, 1, 1, 1],
    pos: [1, 1, 1, 1],
    reports: [1, 1, 1, 1],
    reservations: [1, 1, 1, 1],
  },
  hr_staff: {
    dashboard: [1, 0, 0, 0],
    hr: [1, 1, 1, 1],
    reports: [1, 0, 0, 0],
  },
  inventory_staff: {
    dashboard: [1, 0, 0, 0],
    inventory: [1, 1, 1, 1],
    pos: [1, 0, 0, 0],
    reports: [1, 0, 0, 0],
  },
  cashier: {
    dashboard: [1, 0, 0, 0],
    pos: [1, 1, 1, 0],
    reports: [1, 0, 0, 0],
    reservations: [1, 0, 0, 0],
  },
  host: {
    dashboard: [1, 0, 0, 0],
    pos: [1, 0, 0, 0],
    reports: [1, 0, 0, 0],
    reservations: [1, 1, 1, 1],
  },
};

const ROLE_NAMES = {
  administrator: "Admin",
  hr_staff: "HR Staff",
  inventory_staff: "Inventory Staff",
  cashier: "POS Staff",
  host: "Reservation Staff",
};

function q(queryInterface) {
  return queryInterface.sequelize;
}

async function findRole(queryInterface, slug) {
  const rows = await q(queryInterface).query(
    "SELECT id, name, slug FROM roles WHERE slug = ? LIMIT 1",
    { replacements: [slug], type: "SELECT" }
  );
  return rows[0] || null;
}

async function upsertPermission(queryInterface, roleId, module, flags) {
  const [canView, canCreate, canUpdate, canDelete] = flags;
  const existing = await q(queryInterface).query(
    "SELECT id FROM role_permissions WHERE role_id = ? AND module = ? LIMIT 1",
    { replacements: [roleId, module], type: "SELECT" }
  );
  if (existing[0]) {
    await q(queryInterface).query(
      "UPDATE role_permissions SET can_view = ?, can_create = ?, can_update = ?, can_delete = ? WHERE id = ?",
      {
        replacements: [canView, canCreate, canUpdate, canDelete, existing[0].id],
      }
    );
    return;
  }
  await q(queryInterface).query(
    "INSERT INTO role_permissions (role_id, module, can_view, can_create, can_update, can_delete, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())",
    { replacements: [roleId, module, canView, canCreate, canUpdate, canDelete] }
  );
}

export async function up({ queryInterface }) {
  /* 1. Preserve manager accounts by moving them to Admin. */
  const admin = await findRole(queryInterface, "administrator");
  const manager = await findRole(queryInterface, "manager");
  if (admin && manager) {
    await q(queryInterface).query(
      "UPDATE users SET role_id = ? WHERE role_id = ?",
      { replacements: [admin.id, manager.id] }
    );
    await q(queryInterface).query(
      "DELETE FROM role_permissions WHERE role_id = ?",
      { replacements: [manager.id] }
    );
    await q(queryInterface).query("DELETE FROM roles WHERE id = ?", {
      replacements: [manager.id],
    });
  }

  /* 2. Display names — slugs stay stable. */
  for (const [slug, name] of Object.entries(ROLE_NAMES)) {
    await q(queryInterface).query(
      "UPDATE roles SET name = ?, updated_at = NOW() WHERE slug = ?",
      { replacements: [name, slug] }
    );
  }

  /* 3. Exact least-privilege matrix; remove rows that grant a retired module. */
  for (const [slug, modules] of Object.entries(MATRIX)) {
    const role = await findRole(queryInterface, slug);
    if (!role) continue;
    const allowed = Object.keys(modules);
    await q(queryInterface).query(
      "DELETE FROM role_permissions WHERE role_id = ? AND module NOT IN (" +
        allowed.map(() => "?").join(", ") +
        ")",
      { replacements: [role.id, ...allowed] }
    );
    for (const [module, flags] of Object.entries(modules)) {
      await upsertPermission(queryInterface, role.id, module, flags);
    }
  }

  /* 4. Record the migration itself for the audit trail. */
  await q(queryInterface).query(
    "INSERT INTO audit_logs (user_id, action, module, entity_type, entity_id, description, metadata, ip_address, created_at, updated_at) " +
      "VALUES (NULL, 'role_model.migrated', 'admin', 'role', NULL, ?, ?, NULL, NOW(), NOW())",
    {
      replacements: [
        "Consolidated to five active roles; manager accounts moved to Admin.",
        JSON.stringify({ roles: Object.keys(MATRIX) }),
      ],
    }
  );
}

export async function down({ queryInterface }) {
  /* Best effort: recreate the retired role without moving accounts back. */
  const manager = await findRole(queryInterface, "manager");
  if (!manager) {
    await q(queryInterface).query(
      "INSERT INTO roles (name, slug, description, is_system, created_at, updated_at) " +
        "VALUES ('Manager', 'manager', 'Retired oversight role (restored by rollback).', 1, NOW(), NOW())"
    );
  }
  const restored = await findRole(queryInterface, "manager");
  if (restored) {
    for (const [module, flags] of Object.entries({
      admin: [1, 0, 1, 0],
      dashboard: [1, 0, 0, 0],
      hr: [1, 1, 1, 0],
      inventory: [1, 1, 1, 1],
      pos: [1, 1, 1, 1],
      reports: [1, 0, 0, 0],
      reservations: [1, 1, 1, 1],
    })) {
      await upsertPermission(queryInterface, restored.id, module, flags);
    }
  }
  for (const [slug, name] of Object.entries({
    administrator: "Administrator",
    host: "Host",
    cashier: "Cashier",
  })) {
    await q(queryInterface).query(
      "UPDATE roles SET name = ?, updated_at = NOW() WHERE slug = ?",
      { replacements: [name, slug] }
    );
  }
}
