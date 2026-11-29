import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import bcrypt from "bcrypt";
import config from "../config/env.js";
import { sequelize, Role, RolePermission, User } from "../models/index.js";

const FULL = { canView: true, canCreate: true, canUpdate: true, canDelete: true };
const VIEW = { canView: true, canCreate: false, canUpdate: false, canDelete: false };
const VIEW_CREATE = { canView: true, canCreate: true, canUpdate: false, canDelete: false };
const VIEW_CREATE_UPDATE = {
  canView: true,
  canCreate: true,
  canUpdate: true,
  canDelete: false,
};
const VIEW_UPDATE = { canView: true, canCreate: false, canUpdate: true, canDelete: false };

const MODULES = [
  "admin",
  "dashboard",
  "hr",
  "inventory",
  "pos",
  "reports",
  "reservations",
  "payroll",
  "kitchen",
];

/**
 * Exactly six active roles. `manager` was retired in migration 007; its
 * approval duties now belong to Admin. Slugs for host/cashier stay stable, and
 * migration 014 adds Kitchen Staff. This seed runs after every migration on a
 * fresh database, so the new payroll/kitchen grants live here as well as in 014
 * (which covers databases that already have roles).
 */
const ROLE_DEFINITIONS = [
  {
    slug: "administrator",
    name: "Admin",
    description: "Manages the entire system, accounts, approvals and audit trail.",
    permissions: Object.fromEntries(MODULES.map((module) => [module, FULL])),
  },
  {
    slug: "hr_staff",
    name: "HR Staff",
    description: "Employee records, attendance, shifts and leave.",
    permissions: {
      dashboard: VIEW,
      hr: FULL,
      payroll: FULL,
      reports: VIEW,
    },
  },
  {
    slug: "inventory_staff",
    name: "Inventory Staff",
    description: "Stock receiving, issuing, suppliers, recipes and stock reports.",
    permissions: {
      dashboard: VIEW,
      inventory: FULL,
      pos: VIEW,
      reports: VIEW,
    },
  },
  {
    slug: "cashier",
    name: "POS Staff",
    description: "POS orders, payments, receipts and cashier shifts.",
    permissions: {
      dashboard: VIEW,
      kitchen: VIEW,
      pos: VIEW_CREATE_UPDATE,
      reports: VIEW,
      reservations: VIEW,
    },
  },
  {
    slug: "host",
    name: "Reservation Staff",
    description: "Reservations, guest seating and table assignment.",
    permissions: {
      dashboard: VIEW,
      pos: VIEW,
      reports: VIEW,
      reservations: FULL,
    },
  },
  {
    slug: "kitchen_staff",
    name: "Kitchen Staff",
    description:
      "Kitchen display and food preparation only. No HR, payroll or settings access.",
    permissions: {
      dashboard: VIEW,
      kitchen: FULL,
    },
  },
];

function generatePassword() {
  return `${crypto.randomBytes(12).toString("base64url")}Aa1!`;
}

/**
 * Idempotent: creates what is missing, never overwrites the existing
 * permission matrix or user passwords (unless resetAdmin is explicit).
 */
export async function seedDatabase({ resetAdmin = false } = {}) {
  const summary = { rolesCreated: 0, permissionsCreated: 0, admin: null, generatedPassword: null };

  for (const definition of ROLE_DEFINITIONS) {
    const [role, created] = await Role.findOrCreate({
      where: { slug: definition.slug },
      defaults: {
        name: definition.name,
        slug: definition.slug,
        description: definition.description,
        isSystem: true,
      },
    });
    if (created) summary.rolesCreated += 1;
    else if (role.name !== definition.name || role.description !== definition.description) {
      // Display names are safe to refresh; slugs and IDs remain untouched so
      // existing users, routes and audit rows keep working.
      await role.update({ name: definition.name, description: definition.description });
    }

    for (const [module, flags] of Object.entries(definition.permissions)) {
      const [, permissionCreated] = await RolePermission.findOrCreate({
        where: { roleId: role.id, module },
        defaults: { roleId: role.id, module, ...flags },
      });
      if (permissionCreated) summary.permissionsCreated += 1;
    }
  }

  const adminRole = await Role.findOne({ where: { slug: "administrator" } });
  if (!adminRole) throw new Error("Administrator role could not be created.");

  const email = config.admin.email;
  let admin = await User.findOne({ where: { email } });

  if (!admin) {
    let password = config.admin.password;
    if (!password) {
      password = generatePassword();
      summary.generatedPassword = password;
    }
    const hash = await bcrypt.hash(password, config.auth.bcryptRounds);
    admin = await User.create({
      name: config.admin.name,
      email,
      password: hash,
      roleId: adminRole.id,
      isActive: true,
      passwordChangedAt: new Date(),
    });
    summary.admin = { id: admin.id, email: admin.email, action: "created" };
  } else if (resetAdmin) {
    let password = config.admin.password;
    if (!password) {
      password = generatePassword();
      summary.generatedPassword = password;
    }
    admin.password = await bcrypt.hash(password, config.auth.bcryptRounds);
    admin.passwordChangedAt = new Date();
    admin.failedLoginCount = 0;
    admin.lockedUntil = null;
    admin.isActive = true;
    if (!admin.roleId) admin.roleId = adminRole.id;
    await admin.save();
    summary.admin = { id: admin.id, email: admin.email, action: "password_reset" };
  } else {
    if (!admin.roleId) {
      admin.roleId = adminRole.id;
      await admin.save();
    }
    summary.admin = { id: admin.id, email: admin.email, action: "existing" };
  }

  return summary;
}

const isCli =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  const resetAdmin = process.argv.includes("--reset-admin-password");
  seedDatabase({ resetAdmin })
    .then((summary) => {
      console.log(
        `[seed] roles created: ${summary.rolesCreated}, permissions created: ${summary.permissionsCreated}`
      );
      if (summary.admin) {
        console.log(
          `[seed] administrator ${summary.admin.email}: ${summary.admin.action}`
        );
      }
      if (summary.generatedPassword) {
        console.log(
          `[seed] generated administrator password (shown once): ${summary.generatedPassword}`
        );
      }
      console.log("[seed] done");
    })
    .catch((error) => {
      console.error(`[seed] failed: ${error.message}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await sequelize.close();
    });
}

export default seedDatabase;
