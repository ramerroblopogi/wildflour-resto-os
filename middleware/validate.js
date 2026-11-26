const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isEmail(value) {
  return (
    typeof value === "string" &&
    value.length <= 160 &&
    EMAIL_PATTERN.test(value.trim())
  );
}

export function isNonEmptyString(value, max = 255) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= max
  );
}

export function isMinLength(value, min) {
  return typeof value === "string" && value.length >= min;
}

export function isOneOf(value, allowed) {
  return allowed.includes(value);
}

/** At least 10 characters, one letter and one number. */
export function isStrongPassword(value) {
  return (
    typeof value === "string" &&
    value.length >= 10 &&
    value.length <= 120 &&
    /[A-Za-z]/.test(value) &&
    /\d/.test(value)
  );
}

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Collects the first error per field. Returns null when everything passes.
 */
export function validateFields(fields) {
  const errors = {};
  for (const [name, checks] of Object.entries(fields)) {
    for (const check of checks) {
      if (!check.passes) {
        errors[name] = check.message;
        break;
      }
    }
  }
  return Object.keys(errors).length ? errors : null;
}
