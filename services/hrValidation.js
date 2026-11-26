/** Error type understood by the HR controllers and rendered as a form error. */
export class HrError extends Error {
  constructor(message, { status = 422, code = "HR_VALIDATION", errors = null, details = null } = {}) {
    super(message);
    this.name = "HrError";
    this.status = status;
    this.code = code;
    this.errors = errors;
    this.details = details;
  }
}

export function fail(message, status = 422, code = "HR_VALIDATION", extra = {}) {
  throw new HrError(message, { status, code, ...extra });
}

export function trimOrNull(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text.length ? text : null;
}

export function trimString(value, fallback = "") {
  if (value === undefined || value === null) return fallback;
  return String(value).trim();
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isEmail(value) {
  return typeof value === "string" && value.length <= 160 && EMAIL_PATTERN.test(value.trim());
}

export function isDateOnly(value) {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Parses a form number, returning `null` for blank input. */
export function optionalNumber(value, { min = null, max = null } = {}) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  if (min !== null && parsed < min) return null;
  if (max !== null && parsed > max) return null;
  return parsed;
}

export function optionalId(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function positiveId(value, field = "id") {
  const parsed = optionalId(value);
  if (parsed === null) fail(`Invalid ${field}.`, 400, "HR_INVALID_ID");
  return parsed;
}

export function oneOf(value, allowed, field, fallback = null) {
  if (value === undefined || value === null || value === "") return fallback;
  if (!allowed.includes(value)) {
    fail(`${field} must be one of: ${allowed.join(", ")}.`, 422, "HR_INVALID_VALUE");
  }
  return value;
}

export default { HrError, fail, isEmail, isDateOnly, trimOrNull, trimString };
