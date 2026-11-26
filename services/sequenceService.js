import { sequelize } from "../models/index.js";

/**
 * Human-readable document numbers:
 *   order   WF-YYYYMMDD-0001
 *   receipt RCPT-YYYYMMDD-0001
 *   refund  RFND-YYYYMMDD-0001
 *
 * The date is the Asia/Manila business date; timestamps stay UTC. Counters live
 * in `pos_document_sequences` and are incremented inside the caller's
 * transaction with a row lock, so two concurrent sales can never share a number.
 * The UNIQUE(scope, business_date) index is the final guard.
 */

const PREFIXES = {
  order: "WF",
  receipt: "RCPT",
  refund: "RFND",
};

const manilaDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** `YYYY-MM-DD` in Asia/Manila. */
export function manilaDate(date = new Date()) {
  return manilaDateFormatter.format(date);
}

/** `YYYYMMDD` in Asia/Manila. */
export function businessDateStamp(date = new Date()) {
  return manilaDate(date).replace(/-/g, "");
}

/**
 * Makes sure the daily counter row exists before it is locked.
 * `last_value` starts at 0 and consumes no number, so a rolled-back caller
 * leaves no gap behind.
 */
const ENSURE_COUNTER_SQL =
  "INSERT IGNORE INTO pos_document_sequences " +
  "(scope, business_date, `last_value`, created_at, updated_at) " +
  "VALUES (?, ?, 0, NOW(), NOW())";

/**
 * Reserves and returns the next number for a scope.
 * MUST be called inside a transaction; it takes a row lock on the counter.
 */
export async function nextDocumentNumber({ scope, transaction, date = new Date() }) {
  const prefix = PREFIXES[scope];
  if (!prefix) throw new Error(`Unknown document scope: ${scope}`);
  if (!transaction) throw new Error("nextDocumentNumber requires a transaction");

  const stamp = businessDateStamp(date);
  const businessDate = manilaDate(date);

  // First number of a new day can be raced by two transactions. If both lock a
  // counter that does not exist yet they take compatible gap locks and then
  // deadlock on the INSERT; a deadlocked transaction cannot be retried in
  // place, so the sale would fail. Creating the row first (0, ignored if it
  // already exists) makes the lock below a point lock on a real row: the
  // second transaction waits on the counter instead of deadlocking.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await sequelize.query(ENSURE_COUNTER_SQL, {
        replacements: [scope, businessDate],
        transaction,
      });

      const [rows] = await sequelize.query(
        "SELECT id, `last_value` FROM pos_document_sequences " +
          "WHERE scope = ? AND business_date = ? FOR UPDATE",
        { replacements: [scope, businessDate], transaction }
      );

      // The row must exist now; a missing row means the insert was ignored
      // against a row this transaction cannot read, which the unique index
      // has already decided. Retry rather than allocate a colliding number.
      if (!rows.length) {
        if (attempt === 3) {
          throw new Error("Could not lock the document counter row for this business date.");
        }
        continue;
      }

      const next = Number(rows[0].last_value) + 1;
      await sequelize.query(
        "UPDATE pos_document_sequences SET `last_value` = ?, updated_at = NOW() WHERE id = ?",
        { replacements: [next, rows[0].id], transaction }
      );

      return `${prefix}-${stamp}-${String(next).padStart(4, "0")}`;
    } catch (error) {
      if (error.name !== "SequelizeUniqueConstraintError" || attempt === 3) {
        throw error;
      }
    }
  }

  throw new Error("Could not allocate a document number after 4 attempts.");
}

export default { nextDocumentNumber, manilaDate, businessDateStamp };
