import bcrypt from "bcrypt";
import config from "../config/env.js";
import { User } from "../models/index.js";
import { recordAudit } from "../services/auditService.js";
import { isEmail, normalizeEmail } from "../middleware/validate.js";

const GENERIC_ERROR = "Invalid email or password.";
// Used to equalise timing when the email does not exist.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

const renderLogin = (res, { status = 200, email = "", error = null } = {}) =>
  res.status(status).render("login", {
    title: "Sign in",
    email,
    error,
  });

const safeReturnTo = (value) =>
  typeof value === "string" && value.startsWith("/") && !value.startsWith("//")
    ? value
    : "/dashboard";

export const loginPage = (req, res) => {
  if (req.user) return res.redirect("/dashboard");
  return renderLogin(res);
};

export const registerPage = (req, res) =>
  res.render("register", { title: "Staff accounts" });

export const forgotPasswordPage = (req, res) =>
  res.render("forgotpassword", { title: "Password help" });

export const loginUser = async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = typeof req.body.password === "string" ? req.body.password : "";

  if (!isEmail(email) || password.length === 0) {
    return renderLogin(res, { status: 401, email, error: GENERIC_ERROR });
  }

  const user = await User.findOne({ where: { email } });

  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH);
    await recordAudit({
      action: "auth.login_failed",
      module: "auth",
      description: "Sign-in attempt for an unknown email.",
      metadata: { email },
      req,
    });
    return renderLogin(res, { status: 401, email, error: GENERIC_ERROR });
  }

  if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
    const minutes = Math.max(
      1,
      Math.ceil((new Date(user.lockedUntil).getTime() - Date.now()) / 60000)
    );
    await recordAudit({
      userId: user.id,
      action: "auth.login_blocked",
      module: "auth",
      entityType: "user",
      entityId: user.id,
      description: "Sign-in blocked while the account is locked.",
      req,
    });
    return renderLogin(res, {
      status: 429,
      email,
      error: `Too many failed attempts. Try again in ${minutes} minute(s).`,
    });
  }

  if (!user.isActive) {
    await bcrypt.compare(password, DUMMY_HASH);
    await recordAudit({
      userId: user.id,
      action: "auth.login_inactive",
      module: "auth",
      entityType: "user",
      entityId: user.id,
      description: "Sign-in attempt on an inactive account.",
      req,
    });
    return renderLogin(res, { status: 403, email, error: GENERIC_ERROR });
  }

  const matches = await bcrypt.compare(password, user.password);

  if (!matches) {
    const attempts = (user.failedLoginCount || 0) + 1;
    const shouldLock = attempts >= config.auth.maxLoginAttempts;
    await user.update({
      failedLoginCount: shouldLock ? 0 : attempts,
      lockedUntil: shouldLock
        ? new Date(Date.now() + config.auth.lockMinutes * 60000)
        : user.lockedUntil,
    });
    await recordAudit({
      userId: user.id,
      action: "auth.login_failed",
      module: "auth",
      entityType: "user",
      entityId: user.id,
      description: shouldLock
        ? "Account locked after repeated failed sign-ins."
        : "Incorrect password.",
      metadata: { attempts },
      req,
    });
    return renderLogin(res, {
      status: 401,
      email,
      error: shouldLock
        ? `Too many failed attempts. Try again in ${config.auth.lockMinutes} minute(s).`
        : GENERIC_ERROR,
    });
  }

  const returnTo = safeReturnTo(req.session.returnTo);
  const previousSessionId = req.sessionID;

  await new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });

  req.session.userId = user.id;
  delete req.session.returnTo;

  await new Promise((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });

  await user.update({
    lastLoginAt: new Date(),
    failedLoginCount: 0,
    lockedUntil: null,
  });

  await recordAudit({
    userId: user.id,
    action: "auth.login",
    module: "auth",
    entityType: "user",
    entityId: user.id,
    description: `${user.email} signed in.`,
    metadata: { sessionRotated: previousSessionId !== req.sessionID },
    req,
  });

  req.flash("success_msg", `Welcome back, ${user.name.split(" ")[0]}.`);
  return res.redirect(returnTo);
};

/**
 * Public self-registration was removed in P1: staff accounts are provisioned
 * by an administrator so every account is linked to a role and audit trail.
 */
export const registerUser = async (req, res) => {
  await recordAudit({
    action: "auth.register_blocked",
    module: "auth",
    description: "Public self-registration attempt rejected.",
    metadata: { email: typeof req.body.email === "string" ? req.body.email : null },
    req,
  });
  return res.status(403).render("register", {
    title: "Staff accounts",
    error:
      "Public registration is disabled. Ask an administrator to create your account.",
  });
};

export const logoutPage = (req, res) =>
  res.render("logout", { title: "Sign out" });

export const logoutUser = async (req, res) => {
  const userId = req.user?.id;
  const email = req.user?.email;
  if (userId) {
    await recordAudit({
      userId,
      action: "auth.logout",
      module: "auth",
      entityType: "user",
      entityId: userId,
      description: `${email} signed out.`,
      req,
    });
  }

  await new Promise((resolve) => req.session.destroy(() => resolve()));
  res.clearCookie(config.session.name);
  return res.redirect("/login");
};
