import crypto from "node:crypto";
import { Op, QueryTypes } from "sequelize";
import {
  Reservation,
  Guest,
  ReservationTable,
  RestaurantTable,
  ReservationStatusHistory,
  User,
  sequelize,
} from "../models/index.js";
import { getSettings, parseNumber } from "./settingsService.js";
import { recordAudit } from "./auditService.js";

/**
 * Statuses that hold a table for a time slot. A booking may only be created
 * when no reservation in one of these states overlaps the requested window.
 */
const ACTIVE_STATUSES = ["pending", "confirmed", "seated"];

/** Thrown when a booking cannot be honoured. Carries HTTP 409 semantics. */
export class ReservationConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "ReservationConflictError";
    this.status = 409;
    this.code = "RESERVATION_CONFLICT";
    this.details = details;
  }
}

function pad(value) {
  return String(value).padStart(2, "0");
}

/** "18:30", "18:30:00" or a Date → minutes since midnight. */
export function timeToMinutes(value) {
  if (value instanceof Date) return value.getHours() * 60 + value.getMinutes();
  const parts = String(value ?? "").trim().split(/[T\s:]+/);
  const hour = Number.parseInt(parts[0], 10);
  const minute = Number.parseInt(parts[1], 10) || 0;
  if (!Number.isFinite(hour)) {
    const error = new Error("Invalid reservation time.");
    error.status = 400;
    error.code = "INVALID_TIME";
    throw error;
  }
  return hour * 60 + minute;
}

export function minutesToTime(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** Normalise any accepted date input to a `YYYY-MM-DD` string. */
export function normalizeDate(value) {
  if (value instanceof Date) {
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const match = String(value ?? "").trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) {
    const error = new Error("Invalid reservation date.");
    error.status = 400;
    error.code = "INVALID_DATE";
    throw error;
  }
  return match[1];
}

/** Digits only, preserving an optional leading +. */
export function normalizePhone(value) {
  if (!value) return null;
  const digits = String(value).replace(/\D/g, "");
  return digits || null;
}

/** Legacy helper kept for callers that want a Date object. */
export function parseReservationTime(timeStr) {
  if (!timeStr) return null;
  const minutes = timeToMinutes(timeStr);
  const date = new Date();
  date.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return date;
}

/**
 * Reservation status transitions — valid next statuses.
 */
const TRANSITIONS = {
  pending: ["confirmed", "rejected", "cancelled"],
  confirmed: ["seated", "rejected", "cancelled"],
  seated: ["completed"],
  cancelled: [], // terminal
  rejected: [], // terminal
  completed: [], // terminal
  no_show: [], // terminal
};

/** Check if a status change is valid. */
export function isValidTransition(from, to) {
  if (from === to) return true;
  const allowed = TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

async function slotMinutes(durationMinutes) {
  if (Number.isFinite(durationMinutes) && durationMinutes > 0) {
    return durationMinutes;
  }
  return parseNumber(await getSettings(["reservation_slot_minutes"]), 90);
}

/**
 * Read-only availability probe.
 *
 * Returns the tables whose capacity covers the party and that have no
 * overlapping reservation in the requested window. The authoritative check
 * happens inside `createReservation` under row locks — this helper is only
 * for rendering suggestions.
 */
export async function checkAvailability({
  start,
  date,
  startTime,
  partySize,
  preferredTables = [],
  tablesToExclude = [],
  durationMinutes,
}) {
  const dateStr = normalizeDate(date ?? start);
  const startMinutes = timeToMinutes(
    startTime ?? (start instanceof Date ? `${start.getHours()}:${start.getMinutes()}` : start)
  );
  const duration = await slotMinutes(durationMinutes);
  const buffer = parseNumber(
    (await sequelize.query(
      "SELECT value FROM settings WHERE `key` = 'reservation_buffer_minutes'",
      { type: QueryTypes.SELECT }
    ))[0],
    15
  );

  const candidates = await RestaurantTable.findAll({
    where: { status: { [Op.ne]: "inactive" }, capacity: { [Op.gte]: partySize } },
    order: [["capacity", "ASC"], ["id", "ASC"]],
  });

  const occupied = await occupancyByTable({ dateStr, transaction: null, defaultDuration: duration });

  const exclude = new Set(tablesToExclude);
  const hasConflict = (tableId) =>
    (occupied.get(tableId) ?? []).some(
      (window) =>
        startMinutes < window.end + buffer && window.start < startMinutes + duration + buffer
    );

  let free = candidates.filter((table) => !exclude.has(table.id) && !hasConflict(table.id));

  if (preferredTables.length) {
    const preferred = new Set(preferredTables.map(Number));
    const preferredFree = free.filter((table) => preferred.has(table.id));
    if (preferredFree.length) free = preferredFree;
  }

  return {
    ok: free.length > 0,
    start: `${dateStr} ${minutesToTime(startMinutes)}`,
    end: `${dateStr} ${minutesToTime(startMinutes + duration)}`,
    assignedTables: free.map((table) => ({
      id: table.id,
      label: table.label,
      capacity: table.capacity,
    })),
    conflict: free.length
      ? null
      : { reason: "no_available_table", date: dateStr, startTime: minutesToTime(startMinutes) },
  };
}

/**
 * Builds tableId -> occupied windows (in minutes since midnight) for a date.
 * Must run inside the booking transaction so the rows it reads cannot change.
 */
async function occupancyByTable({ dateStr, transaction, defaultDuration }) {
  const reservations = await Reservation.findAll({
    where: { reservationDate: dateStr, status: { [Op.in]: ACTIVE_STATUSES } },
    include: [
      { model: ReservationTable, as: "tableAssignments", attributes: ["id", "tableId"] },
    ],
    transaction,
    ...(transaction ? { lock: "UPDATE" } : {}),
  });

  const occupied = new Map();
  for (const reservation of reservations) {
    const start = timeToMinutes(reservation.reservationTime);
    const end = start + (reservation.durationMinutes || defaultDuration);
    for (const assignment of reservation.tableAssignments) {
      const windows = occupied.get(assignment.tableId) ?? [];
      windows.push({ start, end, reservationId: reservation.id });
      occupied.set(assignment.tableId, windows);
    }
  }
  return occupied;
}

/** Helper: table ids referenced by active reservations on the target date. */
export async function tablesInUseWindow({ date, startTime = "00:00", durationMinutes = 90 }) {
  const dateStr = normalizeDate(date);
  const occupied = await occupancyByTable({ dateStr, transaction: null, defaultDuration: durationMinutes });
  const used = new Set();

  if (!startTime) {
    for (const tableId of occupied.keys()) used.add(tableId);
    return used;
  }

  const start = timeToMinutes(startTime);
  const end = start + durationMinutes;
  for (const [tableId, windows] of occupied) {
    if (windows.some((window) => start < window.end && window.start < end)) {
      used.add(tableId);
    }
  }
  return used;
}

/**
 * Creates a reservation atomically.
 *
 * Concurrency model (MySQL / InnoDB):
 *   1. The transaction runs at READ COMMITTED so every read after a lock wait
 *      observes the latest committed rows.
 *   2. `SELECT ... FOR UPDATE` on the requested restaurant_tables rows
 *      serialises any two bookings that target the same table. The second
 *      request blocks until the first commits or rolls back.
 *   3. Overlapping reservations are re-read inside the lock, so the loser
 *      sees the winner's row and is rejected with ReservationConflictError
 *      (HTTP 409) instead of double-booking.
 *   4. Everything (reservation, junction rows, audit) is written in the same
 *      transaction, so a rejected booking leaves nothing behind.
 *
 * `restaurant_tables.status` is real-time floor state managed by seating
 * transitions — it is deliberately not mutated here, because a future booking
 * must not mark a table unavailable for the rest of the day.
 */
export async function createReservation({
  code,
  guestId,
  partySize,
  reservationDate,
  reservationTime,
  durationMinutes,
  tableIds = [],
  source = "staff",
  notes = null,
  createdBy = null,
  needsAudit = true,
}) {
  const dateStr = normalizeDate(reservationDate);
  const startMinutes = timeToMinutes(reservationTime);
  const duration = await slotMinutes(durationMinutes);
  const buffer = parseNumber(
    (await sequelize.query(
      "SELECT value FROM settings WHERE `key` = 'reservation_buffer_minutes'",
      { type: QueryTypes.SELECT }
    ))[0],
    15
  );
  const size = Number(partySize);
  if (!Number.isInteger(size) || size < 1) {
    const error = new Error("Party size must be a positive whole number.");
    error.status = 400;
    error.code = "INVALID_PARTY_SIZE";
    throw error;
  }
  if (!code) {
    const error = new Error("A booking reference is required.");
    error.status = 400;
    error.code = "MISSING_CODE";
    throw error;
  }
  if (!guestId) {
    const error = new Error("A guest record is required to create a reservation.");
    error.status = 400;
    error.code = "MISSING_GUEST";
    throw error;
  }

  const requestedIds = [
    ...new Set(tableIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)),
  ].sort((a, b) => a - b);

  const newStart = startMinutes;
  const newEnd = startMinutes + duration;

  return sequelize.transaction(
    { isolationLevel: "READ COMMITTED" },
    async (tx) => {
      /* 1. Lock the table rows this booking competes for (deterministic order
            avoids deadlocks between two requests that list tables in a
            different order). */
      let lockedTables = [];
      if (requestedIds.length) {
        lockedTables = await RestaurantTable.findAll({
          where: { id: { [Op.in]: requestedIds } },
          order: [["id", "ASC"]],
          transaction: tx,
          lock: "UPDATE",
        });
        if (lockedTables.length !== requestedIds.length) {
          throw new ReservationConflictError(
            "One or more requested tables no longer exist.",
            { requestedIds }
          );
        }
        const inactive = lockedTables.find((table) => table.status === "inactive");
        if (inactive) {
          throw new ReservationConflictError(`Table ${inactive.label} is inactive.`, {
            tableId: inactive.id,
          });
        }
        // Explicit selection enforces the same seating rule as auto-assignment:
        // the chosen table(s) must seat the whole party. Without this a party of
        // 15 could be booked onto a 2-seat table because only time overlap was
        // checked (staging found one such booking).
        const seats = lockedTables.reduce(
          (sum, table) => sum + (Number(table.capacity) || 0),
          0
        );
        if (seats < size) {
          throw new ReservationConflictError(
            `${lockedTables.map((table) => table.label).join(", ")} seat${
              seats === 1 ? "s" : ""
            } ${seats}, but this party is ${size}. Choose a table that fits or leave the table blank for automatic assignment.`,
            { tableIds: requestedIds, partySize: size, capacity: seats }
          );
        }
      } else {
        // Auto-assignment: lock the whole candidate pool so two bookings
        // cannot be handed the same "smallest free table".
        await RestaurantTable.findAll({
          where: { capacity: { [Op.gte]: size }, status: { [Op.ne]: "inactive" } },
          order: [["id", "ASC"]],
          transaction: tx,
          lock: "UPDATE",
        });
      }

      /* 2. Re-read the active bookings for the day under lock. */
      const occupied = await occupancyByTable({
        dateStr,
        transaction: tx,
        defaultDuration: duration,
      });

      const conflictFor = (tableId) =>
        (occupied.get(tableId) ?? []).find(
          (window) => newStart < window.end + buffer && window.start < newEnd + buffer
        );

      /* 3. Decide which tables this booking gets, or reject. */
      let assignedTables;
      if (requestedIds.length) {
        const blocked = lockedTables.filter((table) => conflictFor(table.id));
        if (blocked.length) {
          throw new ReservationConflictError(
            `Table ${blocked.map((table) => table.label).join(", ")} is already booked for an overlapping time slot.`,
            {
              tableIds: blocked.map((table) => table.id),
              date: dateStr,
              startTime: minutesToTime(startMinutes),
            }
          );
        }
        assignedTables = lockedTables;
      } else {
        const candidates = await RestaurantTable.findAll({
          where: { capacity: { [Op.gte]: size }, status: { [Op.ne]: "inactive" } },
          order: [["capacity", "ASC"], ["id", "ASC"]],
          transaction: tx,
        });
        const free = candidates.filter((table) => !conflictFor(table.id));
        if (!free.length) {
          throw new ReservationConflictError(
            "No table is available for the selected time.",
            { date: dateStr, startTime: minutesToTime(startMinutes), partySize: size }
          );
        }
        assignedTables = [free[0]];
      }

      /* 4. Guest snapshot + reservation row. */
      const guest = await Guest.findByPk(guestId, { transaction: tx });
      if (!guest) {
        const error = new Error("Guest record not found.");
        error.status = 400;
        error.code = "GUEST_NOT_FOUND";
        throw error;
      }

      const isPublic = source === "public";
      const now = new Date();
      const reservation = await Reservation.create(
        {
          code,
          guestId: guest.id,
          guestName: guest.name,
          guestEmail: guest.email,
          guestPhone: guest.phone,
          partySize: size,
          reservationDate: dateStr,
          reservationTime: minutesToTime(startMinutes),
          durationMinutes: duration,
          tableId: assignedTables[0]?.id ?? null,
          source: isPublic ? "public" : "staff",
          notes,
          createdBy,
          status: isPublic ? "pending" : "confirmed",
          confirmedAt: isPublic ? null : now,
          publicTokenHash: isPublic
            ? crypto.createHash("sha256").update(`${code}:${now.getTime()}:${crypto.randomUUID()}`).digest("hex")
            : null,
          publicTokenExpiresAt: isPublic
            ? new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
            : null,
        },
        { transaction: tx }
      );

      /* 5. Junction rows — written in the same transaction as the booking. */
      if (assignedTables.length) {
        await ReservationTable.bulkCreate(
          assignedTables.map((table) => ({
            reservationId: reservation.id,
            tableId: table.id,
          })),
          { transaction: tx }
        );
        await ReservationStatusHistory.create(
          {
            reservationId: reservation.id,
            fromStatus: null,
            toStatus: reservation.status,
            changedBy: createdBy,
            reason: isPublic ? "Public booking request" : "Created by staff",
          },
          { transaction: tx }
        );
      }

      /* 6. Audit inside the same transaction, so a rollback leaves no claim. */
      if (needsAudit) {
        await recordAudit({
          userId: createdBy,
          action: isPublic ? "public_booking_created" : "reservation_created",
          module: "reservations",
          entityType: "reservation",
          entityId: reservation.id,
          description: `Reservation ${reservation.code} created for party of ${size}`,
          metadata: {
            code: reservation.code,
            guestId: guest.id,
            tableIds: assignedTables.map((table) => table.id),
            source: isPublic ? "public" : "staff",
          },
          transaction: tx,
        });
      }

      return { reservation, assignedTables };
    }
  );
}

/** Public booking confirmation lookup via secure token. */
export async function lookupPublicReservation({ tokenHash, code }) {
  const where = [];
  if (tokenHash) where.push({ publicTokenHash: tokenHash });
  if (code) where.push({ code: { [Op.like]: `${code}%` } });
  if (!where.length) return null;

  const reservation = await Reservation.findOne({
    where: {
      [Op.or]: where,
      publicTokenExpiresAt: { [Op.gt]: new Date() },
    },
    include: [
      { model: Guest, as: "guest", attributes: ["id", "name", "email", "phone"] },
      {
        model: ReservationTable,
        as: "tableAssignments",
        include: [{ model: RestaurantTable, as: "table" }],
      },
      { model: User, as: "creator", attributes: ["id", "name"] },
    ],
  });
  return reservation ? reservation.get({ plain: true }) : null;
}

/** Staff confirm / reject / cancel transitions, each with audit. */
export async function transitionReservation({
  reservationId,
  toStatus,
  changedBy,
  reason = null,
}) {
  return sequelize.transaction(async (tx) => {
    const reservation = await Reservation.findByPk(reservationId, {
      include: [
        { model: Guest, as: "guest" },
        { model: ReservationTable, as: "tableAssignments" },
      ],
      transaction: tx,
      lock: "UPDATE",
    });

    if (!reservation) {
      const error = new Error("Reservation not found.");
      error.status = 404;
      throw error;
    }

    if (!isValidTransition(reservation.status, toStatus)) {
      const error = new Error(
        `Invalid transition from ${reservation.status} to ${toStatus}.`
      );
      error.status = 409;
      throw error;
    }

    const prevStatus = reservation.status;
    const stampField = {
      confirmed: "confirmedAt",
      seated: "seatedAt",
      completed: "completedAt",
      cancelled: "cancelledAt",
      rejected: "rejectedAt",
    }[toStatus];

    await reservation.update(
      {
        status: toStatus,
        cancelReason: toStatus === "cancelled" || toStatus === "rejected" ? reason : reservation.cancelReason,
        ...(stampField ? { [stampField]: new Date() } : {}),
      },
      { transaction: tx }
    );

    for (const assignment of reservation.tableAssignments) {
      await RestaurantTable.update(
        { status: toStatus === "seated" ? "occupied" : "available" },
        { where: { id: assignment.tableId }, transaction: tx }
      );
    }

    await ReservationStatusHistory.create(
      {
        reservationId,
        fromStatus: prevStatus,
        toStatus,
        changedBy,
        reason,
      },
      { transaction: tx }
    );

    await recordAudit({
      userId: changedBy,
      action: "reservation_status_transition",
      module: "reservations",
      entityType: "reservation",
      entityId: reservationId,
      description: `Reservation ${reservation.code} ${prevStatus} → ${toStatus}`,
      metadata: { reason },
      transaction: tx,
    });

    return { reservation, prevStatus };
  });
}

/** Public: check status using booking reference code or token. */
export async function checkPublicStatus({ tokenHash, code }) {
  return lookupPublicReservation({ tokenHash, code });
}

export default {
  checkAvailability,
  tablesInUseWindow,
  createReservation,
  transitionReservation,
  checkPublicStatus,
  isValidTransition,
  normalizePhone,
  normalizeDate,
  timeToMinutes,
  minutesToTime,
  ReservationConflictError,
};
