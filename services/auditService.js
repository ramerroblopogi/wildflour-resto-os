import { AuditLog } from "../models/index.js";

const REDACTED_KEYS = new Set([
  "password",
  "passwordhash",
  "confirmpassword",
  "csrf",
  "csrftoken",
  "_csrf",
  "token",
  "secret",
]);

function redact(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 3) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((entry) => redact(entry, depth + 1));
  }
  const output = {};
  for (const [key, entry] of Object.entries(value)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      output[key] = "[redacted]";
    } else {
      output[key] = redact(entry, depth + 1);
    }
  }
  return output;
}

/**
 * Writes an audit row. Audit failures must never break the user's request,
 * so they are logged to the server console instead of thrown.
 */
export async function recordAudit({
  userId = null,
  action,
  module,
  entityType = null,
  entityId = null,
  description = null,
  metadata = null,
  req = null,
  transaction = null,
} = {}) {
  try {
    await AuditLog.create(
      {
        userId,
        action,
        module,
        entityType,
        entityId,
        description,
        metadata: metadata ? redact(metadata) : null,
        ipAddress: req?.ip ?? null,
      },
      { transaction }
    );
  } catch (error) {
    console.error(`[audit] failed to record "${action}": ${error.message}`);
  }
}

export default { recordAudit };
