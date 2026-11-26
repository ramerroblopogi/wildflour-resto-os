import { User, Role, RolePermission, Employee } from "../models/index.js";

const ACTION_FIELDS = {
  view: "canView",
  create: "canCreate",
  update: "canUpdate",
  delete: "canDelete",
};

function buildPermissionMap(rolePermissions = []) {
  const map = {};
  for (const permission of rolePermissions) {
    map[permission.module] = {
      view: Boolean(permission.canView),
      create: Boolean(permission.canCreate),
      update: Boolean(permission.canUpdate),
      delete: Boolean(permission.canDelete),
    };
  }
  return map;
}

/**
 * Loads req.user from the session and exposes permission helpers to views.
 * Deactivated or deleted accounts are logged out immediately.
 */
export async function loadUser(req, res, next) {
  res.locals.currentUser = null;
  res.locals.permissions = {};
  res.locals.can = () => false;

  const userId = req.session?.userId;
  if (!userId) return next();

  try {
    const user = await User.findByPk(userId, {
      include: [
        {
          model: Role,
          as: "role",
          include: [{ model: RolePermission, as: "permissions" }],
        },
        { model: Employee, as: "employee" },
      ],
    });

    if (!user || !user.isActive) {
      req.session.destroy(() => {});
      return next();
    }

    const permissions = buildPermissionMap(user.role?.permissions);
    req.user = user;
    res.locals.currentUser = user;
    res.locals.permissions = permissions;
    res.locals.can = (module, action = "view") =>
      Boolean(permissions[module] && permissions[module][action]);

    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireAuth(req, res, next) {
  if (req.user) return next();
  if (req.method === "GET") req.session.returnTo = req.originalUrl;
  req.flash("error_msg", "Please sign in to continue.");
  return res.redirect("/login");
}

export function requireGuest(req, res, next) {
  if (!req.user) return next();
  return res.redirect("/dashboard");
}

/**
 * Backend authorization. Pass the module and one of view|create|update|delete.
 * Hiding a nav link is never enough; every protected route uses this.
 */
function inactiveEmployee(user) {
  return Boolean(user?.employee && user.employee.status !== "active");
}

function denyInactiveEmployee(res) {
  res.status(403);
  return res.render("errors/403", {
    title: "Employee record inactive",
    message:
      "Your employee record is not active, so operational modules are unavailable. Ask HR to reactivate it.",
  });
}

export function requirePermission(module, action = "view") {
  const field = ACTION_FIELDS[action];
  if (!field) throw new Error(`Unknown permission action: ${action}`);

  return (req, res, next) => {
    if (!req.user) {
      if (req.method === "GET") req.session.returnTo = req.originalUrl;
      req.flash("error_msg", "Please sign in to continue.");
      return res.redirect("/login");
    }
    if (inactiveEmployee(req.user)) return denyInactiveEmployee(res);

    const permission = req.user.role?.permissions?.find(
      (entry) => entry.module === module
    );

    if (permission && permission[field]) return next();

    res.status(403);
    return res.render("errors/403", {
      title: "Access denied",
      requiredModule: module,
      requiredAction: action,
    });
  };
}

export function requireAnyPermission(requirements = []) {
  return (req, res, next) => {
    if (!req.user) return res.redirect("/login");
    if (inactiveEmployee(req.user)) return denyInactiveEmployee(res);
    const allowed = requirements.some(({ module, action = "view" }) => {
      const field = ACTION_FIELDS[action];
      const permission = req.user.role?.permissions?.find(
        (entry) => entry.module === module
      );
      return Boolean(permission && field && permission[field]);
    });
    if (allowed) return next();
    res.status(403);
    return res.render("errors/403", { title: "Access denied" });
  };
}

export function can(user, module, action = "view") {
  const field = ACTION_FIELDS[action];
  const permission = user?.role?.permissions?.find(
    (entry) => entry.module === module
  );
  return Boolean(permission && field && permission[field]);
}
