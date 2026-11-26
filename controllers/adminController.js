import bcrypt from "bcrypt";
import { Op, QueryTypes } from "sequelize";
import {
  sequelize,
  User,
  Role,
  RolePermission,
  Employee,
  MenuItem,
  InventoryItem,
  Setting,
  AuditLog,
} from "../models/index.js";
import config from "../config/env.js";
import { can } from "../middleware/auth.js";
import { recordAudit } from "../services/auditService.js";
import { isEmail, normalizeEmail, isStrongPassword } from "../middleware/validate.js";

const MODULES = [
  "admin",
  "dashboard",
  "hr",
  "inventory",
  "pos",
  "reports",
  "reservations",
];

const ACTIONS = [
  ["canView", "View"],
  ["canCreate", "Create"],
  ["canUpdate", "Update"],
  ["canDelete", "Approve / delete"],
];

function pageLinks({ basePath, query, page, pageCount }) {
  const build = (target) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) {
      if (key === "page" || value === undefined || value === "") continue;
      params.set(key, value);
    }
    if (target > 1) params.set("page", String(target));
    const suffix = params.toString();
    return suffix ? `${basePath}?${suffix}` : basePath;
  };
  return {
    page,
    pageCount,
    prev: page > 1 ? build(page - 1) : null,
    next: page < pageCount ? build(page + 1) : null,
  };
}

export const system = async (req, res) => {
  const [versionRows, tableRows, migrationRows, counts] = await Promise.all([
    sequelize.query("SELECT VERSION() AS version", { type: QueryTypes.SELECT }),
    sequelize.query(
      `SELECT table_name AS name, table_rows AS approxRows, engine
         FROM information_schema.tables
        WHERE table_schema = DATABASE()
        ORDER BY table_name`,
      { type: QueryTypes.SELECT }
    ),
    sequelize
      .query(
        "SELECT name, batch, applied_at FROM schema_migrations ORDER BY name",
        { type: QueryTypes.SELECT }
      )
      .catch(() => []),
    Promise.all([
      User.count(),
      Role.count(),
      Employee.count(),
      MenuItem.count(),
      InventoryItem.count(),
      Setting.count(),
      AuditLog.count(),
    ]),
  ]);

  const [users, roles, employees, menuItems, inventoryItems, settings, auditEntries] =
    counts;

  return res.render("admin/system", {
    title: "System health",
    database: {
      version: versionRows[0]?.version ?? "unknown",
      name: sequelize.config.database,
      tables: tableRows,
    },
    migrations: migrationRows,
    counts: {
      users,
      roles,
      employees,
      menuItems,
      inventoryItems,
      settings,
      auditEntries,
    },
    runtime: {
      node: process.version,
      environment: process.env.NODE_ENV || "development",
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    },
  });
};

/* ── Accounts ─────────────────────────────────────────────────────────────── */

async function accountFormOptions(currentUserId = null, currentEmployeeId = null) {
  const [roles, employees, linked] = await Promise.all([
    Role.findAll({ order: [["id", "ASC"]] }),
    Employee.findAll({
      where: { status: { [Op.ne]: "inactive" } },
      attributes: ["id", "employeeNo", "firstName", "lastName", "status"],
      order: [
        ["lastName", "ASC"],
        ["firstName", "ASC"],
      ],
    }),
    User.findAll({
      where: { employeeId: { [Op.ne]: null } },
      attributes: ["id", "employeeId"],
    }),
  ]);
  const taken = new Map(
    linked
      .filter((user) => user.id !== currentUserId)
      .map((user) => [user.employeeId, user.id])
  );
  return {
    roles,
    employees: employees.map((employee) => ({
      ...employee.get({ plain: true }),
      available: !taken.has(employee.id) || employee.id === currentEmployeeId,
    })),
    actions: ACTIONS,
  };
}

export const users = async (req, res) => {
  const where = {};
  if (req.query.q) {
    const term = `%${String(req.query.q).trim()}%`;
    where[Op.or] = [{ name: { [Op.like]: term } }, { email: { [Op.like]: term } }];
  }
  if (req.query.role) where.roleId = Number(req.query.role);
  if (req.query.status === "active") where.isActive = true;
  if (req.query.status === "inactive") where.isActive = false;

  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = 25;
  const [{ rows, count }, roles] = await Promise.all([
    User.findAndCountAll({
      where,
      include: [
        { model: Role, as: "role", attributes: ["id", "name", "slug"] },
        {
          model: Employee,
          as: "employee",
          attributes: ["id", "employeeNo", "firstName", "lastName"],
        },
      ],
      order: [
        ["is_active", "DESC"],
        ["name", "ASC"],
      ],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    Role.findAll({ order: [["id", "ASC"]] }),
  ]);

  return res.render("admin/users", {
    title: "Users & accounts",
    users: rows,
    total: count,
    roles,
    filters: {
      q: req.query.q || "",
      role: req.query.role || "",
      status: req.query.status || "",
    },
    pagination: pageLinks({
      basePath: "/admin/users",
      query: req.query,
      page,
      pageCount: Math.max(1, Math.ceil(count / pageSize)),
    }),
    currentUserId: req.user.id,
    canCreate: can(req.user, "admin", "create"),
    canUpdate: can(req.user, "admin", "update"),
    canDelete: can(req.user, "admin", "delete"),
  });
};

export const userNew = async (req, res) => {
  let form = { isActive: true };
  // Deep link from an employee profile: prefill the person, not a password.
  if (req.query.employee) {
    const employee = await Employee.findByPk(req.query.employee);
    if (employee) {
      form = {
        name: `${employee.firstName} ${employee.lastName}`.trim(),
        email: employee.email || "",
        employeeId: employee.id,
        isActive: true,
      };
    }
  }
  return res.render("admin/user-form", {
    title: "New account",
    mode: "create",
    form,
    errors: {},
    errorMessage: null,
    currentUserId: req.user.id,
    ...(await accountFormOptions(null, form.employeeId || null)),
  });
};

export const userEdit = async (req, res) => {
  const user = await User.findByPk(req.params.id);
  if (!user) {
    req.flash("error_msg", "Account not found.");
    return res.redirect("/admin/users");
  }
  return res.render("admin/user-form", {
    title: `Edit ${user.name}`,
    mode: "edit",
    form: user.get({ plain: true }),
    errors: {},
    errorMessage: null,
    currentUserId: req.user.id,
    ...(await accountFormOptions(user.id, user.employeeId)),
  });
};

function accountErrors(input) {
  const errors = {};
  if (!String(input.name || "").trim()) errors.name = "Full name is required.";
  if (!isEmail(normalizeEmail(input.email))) errors.email = "Enter a valid email address.";
  if (!input.roleId) errors.roleId = "Choose a role.";
  return errors;
}

export const userCreate = async (req, res) => {
  const errors = accountErrors(req.body);
  if (!isStrongPassword(req.body.password)) {
    errors.password = "Use at least 10 characters with a letter and a number.";
  }
  if (req.body.password !== req.body.confirm_password) {
    errors.confirm_password = "The two passwords do not match.";
  }
  const email = normalizeEmail(req.body.email);
  if (!errors.email && (await User.findOne({ where: { email } }))) {
    errors.email = "An account with that email already exists.";
  }
  const role = req.body.roleId ? await Role.findByPk(req.body.roleId) : null;
  if (!role) errors.roleId = "Choose a valid role.";

  const employeeId = req.body.employeeId ? Number(req.body.employeeId) : null;
  if (employeeId) {
    const linked = await User.findOne({ where: { employeeId } });
    if (linked) errors.employeeId = "That employee already has a login account.";
  }

  if (Object.keys(errors).length) {
    return res.status(400).render("admin/user-form", {
      title: "New account",
      mode: "create",
      form: req.body,
      errors,
      errorMessage: "Please correct the highlighted fields.",
      currentUserId: req.user.id,
      ...(await accountFormOptions()),
    });
  }

  const password = await bcrypt.hash(req.body.password, config.auth.bcryptRounds);
  const user = await User.create({
    name: String(req.body.name).trim().slice(0, 120),
    email,
    password,
    roleId: role.id,
    employeeId,
    isActive: req.body.isActive !== "0",
    passwordChangedAt: new Date(),
    createdBy: req.user.id,
  });

  await recordAudit({
    userId: req.user.id,
    action: "admin.user.create",
    module: "admin",
    entityType: "user",
    entityId: user.id,
    description: `Created account ${user.email} with role ${role.name}`,
    metadata: { email: user.email, role: role.slug, employeeId },
    req,
  });
  req.flash("success_msg", `Account ${user.email} created.`);
  return res.redirect("/admin/users");
};

export const userUpdate = async (req, res) => {
  const user = await User.findByPk(req.params.id);
  if (!user) {
    req.flash("error_msg", "Account not found.");
    return res.redirect("/admin/users");
  }
  const errors = accountErrors(req.body);
  const email = normalizeEmail(req.body.email);
  const duplicate = await User.findOne({ where: { email, id: { [Op.ne]: user.id } } });
  if (duplicate) errors.email = "Another account already uses that email.";

  const role = req.body.roleId ? await Role.findByPk(req.body.roleId) : null;
  if (!role) errors.roleId = "Choose a valid role.";
  if (user.id === req.user.id && role && role.id !== user.roleId) {
    errors.roleId = "You cannot change your own role.";
  }

  const employeeId = req.body.employeeId ? Number(req.body.employeeId) : null;
  if (employeeId && employeeId !== user.employeeId) {
    const linked = await User.findOne({
      where: { employeeId, id: { [Op.ne]: user.id } },
    });
    if (linked) errors.employeeId = "That employee already has a login account.";
  }
  if (user.id === req.user.id && employeeId !== user.employeeId) {
    errors.employeeId = "You cannot change the employee link on your own account.";
  }

  if (Object.keys(errors).length) {
    return res.status(400).render("admin/user-form", {
      title: `Edit ${user.name}`,
      mode: "edit",
      form: { ...req.body, id: user.id },
      errors,
      errorMessage: "Please correct the highlighted fields.",
      currentUserId: req.user.id,
      ...(await accountFormOptions(user.id, user.employeeId)),
    });
  }

  await user.update({
    name: String(req.body.name).trim().slice(0, 120),
    email,
    roleId: role.id,
    employeeId,
    isActive: user.id === req.user.id ? user.isActive : req.body.isActive !== "0",
  });

  await recordAudit({
    userId: req.user.id,
    action: "admin.user.update",
    module: "admin",
    entityType: "user",
    entityId: user.id,
    description: `Updated account ${user.email}`,
    metadata: { email: user.email, role: role.slug, employeeId },
    req,
  });
  req.flash("success_msg", "Account updated.");
  return res.redirect("/admin/users");
};

export const userToggle = async (req, res) => {
  const user = await User.findByPk(req.params.id);
  if (!user) {
    req.flash("error_msg", "Account not found.");
    return res.redirect("/admin/users");
  }
  if (user.id === req.user.id) {
    req.flash("error_msg", "You cannot deactivate your own account.");
    return res.redirect("/admin/users");
  }

  const next = !user.isActive;
  if (!next) {
    const adminRole = await Role.findOne({ where: { slug: "administrator" } });
    if (user.roleId === adminRole?.id) {
      const activeAdmins = await User.count({
        where: { roleId: adminRole.id, isActive: true },
      });
      if (activeAdmins <= 1) {
        req.flash("error_msg", "At least one active Admin account must remain.");
        return res.redirect("/admin/users");
      }
    }
  }

  await user.update({ isActive: next });
  await recordAudit({
    userId: req.user.id,
    action: next ? "admin.user.activate" : "admin.user.deactivate",
    module: "admin",
    entityType: "user",
    entityId: user.id,
    description: `${next ? "Activated" : "Deactivated"} account ${user.email}`,
    req,
  });
  req.flash("success_msg", `${user.email} is now ${next ? "active" : "inactive"}.`);
  return res.redirect("/admin/users");
};

export const userResetPassword = async (req, res) => {
  const user = await User.findByPk(req.params.id);
  if (!user) {
    req.flash("error_msg", "Account not found.");
    return res.redirect("/admin/users");
  }
  if (!isStrongPassword(req.body.password)) {
    req.flash("error_msg", "Use at least 10 characters with a letter and a number.");
    return res.redirect(`/admin/users/${user.id}/edit`);
  }
  if (req.body.password !== req.body.confirm_password) {
    req.flash("error_msg", "The two passwords do not match.");
    return res.redirect(`/admin/users/${user.id}/edit`);
  }

  await user.update({
    password: await bcrypt.hash(req.body.password, config.auth.bcryptRounds),
    passwordChangedAt: new Date(),
    failedLoginCount: 0,
    lockedUntil: null,
  });
  await recordAudit({
    userId: req.user.id,
    action: "admin.user.password_reset",
    module: "admin",
    entityType: "user",
    entityId: user.id,
    description: `Reset the password for ${user.email}`,
    req,
  });
  req.flash("success_msg", `Password reset for ${user.email}. Share it privately.`);
  return res.redirect("/admin/users");
};

/* ── Roles & permissions ──────────────────────────────────────────────────── */

export const roles = async (req, res) => {
  const rows = await Role.findAll({
    include: [{ model: RolePermission, as: "permissions" }],
    order: [["id", "ASC"]],
  });
  const view = rows.map((role) => {
    const byModule = new Map(role.permissions.map((row) => [row.module, row]));
    return {
      id: role.id,
      name: role.name,
      slug: role.slug,
      description: role.description,
      isAdmin: role.slug === "administrator",
      rows: MODULES.map((module) => {
        const row = byModule.get(module);
        return {
          module,
          canView: Boolean(row?.canView),
          canCreate: Boolean(row?.canCreate),
          canUpdate: Boolean(row?.canUpdate),
          canDelete: Boolean(row?.canDelete),
        };
      }),
    };
  });
  return res.render("admin/roles", {
    title: "Roles & permissions",
    roles: view,
    actions: ACTIONS,
    canUpdate: can(req.user, "admin", "update"),
  });
};

export const rolePermissionsUpdate = async (req, res) => {
  const role = await Role.findOne({
    where: { slug: req.params.slug },
    include: [{ model: RolePermission, as: "permissions" }],
  });
  if (!role) {
    req.flash("error_msg", "Role not found.");
    return res.redirect("/admin/roles");
  }
  if (role.slug === "administrator") {
    req.flash("error_msg", "Admin permissions are fixed and cannot be reduced.");
    return res.redirect("/admin/roles");
  }

  const changes = [];
  await sequelize.transaction(async (transaction) => {
    for (const module of MODULES) {
      if (module === "admin") continue; // Admin module is Admin-only by design.
      const flags = {
        canView: req.body[`${module}_view`] === "1",
        canCreate: req.body[`${module}_create`] === "1",
        canUpdate: req.body[`${module}_update`] === "1",
        canDelete: req.body[`${module}_delete`] === "1",
      };
      if (module === "dashboard") flags.canView = true;

      const existing = role.permissions.find((permission) => permission.module === module);
      if (!existing) {
        if (Object.values(flags).some(Boolean)) {
          await RolePermission.create(
            { roleId: role.id, module, ...flags },
            { transaction }
          );
          changes.push(`${module}: granted`);
        }
        continue;
      }
      const changed =
        existing.canView !== flags.canView ||
        existing.canCreate !== flags.canCreate ||
        existing.canUpdate !== flags.canUpdate ||
        existing.canDelete !== flags.canDelete;
      if (changed) {
        await existing.update(flags, { transaction });
        changes.push(
          `${module}: ${Object.entries(flags)
            .filter(([, value]) => value)
            .map(([key]) => key.replace("can", "").toLowerCase())
            .join("/") || "none"}`
        );
      }
    }
  });

  await recordAudit({
    userId: req.user.id,
    action: "admin.role.permissions_update",
    module: "admin",
    entityType: "role",
    entityId: role.id,
    description: `Updated permissions for ${role.name}`,
    metadata: { role: role.slug, changes },
    req,
  });
  req.flash("success_msg", `Permissions saved for ${role.name}.`);
  return res.redirect("/admin/roles");
};

/* ── Audit trail ──────────────────────────────────────────────────────────── */

export const audit = async (req, res) => {
  const where = {};
  if (req.query.q) {
    const term = `%${String(req.query.q).trim()}%`;
    where[Op.or] = [
      { action: { [Op.like]: term } },
      { description: { [Op.like]: term } },
    ];
  }
  if (req.query.module) where.module = req.query.module;
  if (req.query.user) where.userId = Number(req.query.user);
  if (req.query.from || req.query.to) {
    where.created_at = {};
    if (req.query.from) where.created_at[Op.gte] = new Date(`${req.query.from}T00:00:00+08:00`);
    if (req.query.to) {
      const end = new Date(`${req.query.to}T00:00:00+08:00`);
      end.setDate(end.getDate() + 1);
      where.created_at[Op.lt] = end;
    }
  }

  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = 50;
  const [{ rows, count }, users, modules] = await Promise.all([
    AuditLog.findAndCountAll({
      where,
      include: [{ model: User, as: "user", attributes: ["id", "name", "email"] }],
      order: [["id", "DESC"]],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    User.findAll({ attributes: ["id", "name", "email"], order: [["name", "ASC"]] }),
    AuditLog.findAll({
      attributes: ["module"],
      group: ["module"],
      order: [["module", "ASC"]],
      raw: true,
    }),
  ]);

  return res.render("admin/audit", {
    title: "Audit log",
    entries: rows,
    total: count,
    users,
    modules: modules.map((row) => row.module),
    filters: {
      q: req.query.q || "",
      module: req.query.module || "",
      user: req.query.user || "",
      from: req.query.from || "",
      to: req.query.to || "",
    },
    pagination: pageLinks({
      basePath: "/admin/audit",
      query: req.query,
      page,
      pageCount: Math.max(1, Math.ceil(count / pageSize)),
    }),
  });
};

export default {
  system,
  users,
  userNew,
  userEdit,
  userCreate,
  userUpdate,
  userToggle,
  userResetPassword,
  roles,
  rolePermissionsUpdate,
  audit,
};
