import crypto from "node:crypto";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/**
 * Issues one CSRF token per session and verifies it on every unsafe method.
 * Clients may send it as `_csrf` in a form body or `X-CSRF-Token` header.
 */
export function csrfProtection(req, res, next) {
  if (!req.session) return next();

  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  }
  res.locals.csrfToken = req.session.csrfToken;

  if (SAFE_METHODS.has(req.method)) return next();

  const supplied =
    (req.body && req.body._csrf) ||
    req.get("x-csrf-token") ||
    req.get("x-xsrf-token");

  if (safeEqual(supplied, req.session.csrfToken)) return next();

  const error = new Error("Invalid or missing CSRF token.");
  error.status = 403;
  error.code = "EBADCSRFTOKEN";
  next(error);
}

export default csrfProtection;
