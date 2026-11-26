import { Op, QueryTypes } from "sequelize";
import { sequelize, Employee, Shift, Department, User } from "../models/index.js";
import { recordAudit } from "./auditService.js";
import {
  localDate,
  timeToMinutes,
  minutesToTime,
  addDays,
  dateRange,
  startOfWeek,
  weekdayName,
} from "./hrTime.js";
import { hrPolicy } from "./attendanceService.js";
import {
  fail,
  HrError,
  trimOrNull,
  trimString,
  optionalId,
  isDateOnly,
} from "./hrValidation.js";

export const SHIFT_STATUSES = ["scheduled", "completed", "absent", "cancelled"];
const ACTIVE_SHIFT_STATUSES = ["scheduled", "completed"];

/** Half-open interval overlap: [aStart, aEnd) ∩ [bStart, bEnd) ≠ ∅. */
export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

export function normalizeShiftInput(input = {}) {
  const errors = {};
  const values = {
    employeeId: optionalId(input.employeeId),
    shiftDate: trimOrNull(input.shiftDate),
    startTime: trimOrNull(input.startTime),
    endTime: trimOrNull(input.endTime),
    station: trimOrNull(input.station),
    notes: trimOrNull(input.notes),
    status: trimString(input.status, "scheduled") || "scheduled",
  };

  if (!values.employeeId) errors.employeeId = "Select an employee.";
  if (!values.shiftDate || !isDateOnly(values.shiftDate)) {
    errors.shiftDate = "Enter a valid shift date.";
  }
  if (!values.startTime) errors.startTime = "Start time is required.";
  if (!values.endTime) errors.endTime = "End time is required.";
  if (values.station && values.station.length > 60) {
    errors.station = "Station must be 60 characters or fewer.";
  }
  if (values.notes && values.notes.length > 255) {
    errors.notes = "Notes must be 255 characters or fewer.";
  }
  if (!SHIFT_STATUSES.includes(values.status)) {
    errors.status = `Status must be one of: ${SHIFT_STATUSES.join(", ")}.`;
  }

  let startMinutes = null;
  let endMinutes = null;
  if (values.startTime) {
    try {
      startMinutes = timeToMinutes(values.startTime);
    } catch {
      errors.startTime = "Enter a valid start time.";
    }
  }
  if (values.endTime) {
    try {
      endMinutes = timeToMinutes(values.endTime);
    } catch {
      errors.endTime = "Enter a valid end time.";
    }
  }
  if (
    startMinutes !== null &&
    endMinutes !== null &&
    !errors.startTime &&
    !errors.endTime &&
    endMinutes <= startMinutes
  ) {
    errors.endTime =
      "End time must be after start time. Overnight shifts are not supported by this schema.";
  }

  return { errors, values, startMinutes, endMinutes, hasErrors: Object.keys(errors).length > 0 };
}

function validationError(errors) {
  return new HrError("Please correct the highlighted fields.", {
    status: 422,
    code: "HR_VALIDATION",
    errors,
  });
}

async function assertEmployeeSchedulable(employeeId, transaction, { lock = false } = {}) {
  const employee = await Employee.findByPk(employeeId, {
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!employee) {
    throw validationError({ employeeId: "That employee no longer exists." });
  }
  if (employee.status === "inactive") {
    fail("An inactive employee cannot be scheduled.", 409, "HR_EMPLOYEE_INACTIVE");
  }
  return employee;
}

async function lockShiftsForDate(employeeId, shiftDate, transaction) {
  return Shift.findAll({
    where: {
      employeeId,
      shiftDate,
      status: { [Op.in]: ACTIVE_SHIFT_STATUSES },
    },
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
}

function findConflict(existing, startMinutes, endMinutes, excludeId = null) {
  return existing.find((shift) => {
    if (excludeId && shift.id === excludeId) return false;
    const otherStart = timeToMinutes(shift.startTime);
    const otherEnd = timeToMinutes(shift.endTime);
    return overlaps(startMinutes, endMinutes, otherStart, otherEnd);
  });
}

function conflictError(conflict) {
  return new HrError(
    `That time overlaps an existing shift (${minutesToTime(
      timeToMinutes(conflict.startTime)
    )}–${minutesToTime(timeToMinutes(conflict.endTime))} on ${conflict.shiftDate}).`,
    { status: 409, code: "HR_SHIFT_OVERLAP", details: { conflictId: conflict.id } }
  );
}

export async function createShift({ input = {}, actorId = null, req = null } = {}) {
  const { errors, values, startMinutes, endMinutes } = normalizeShiftInput(input);
  if (Object.keys(errors).length) throw validationError(errors);

  const policy = await hrPolicy();
  if (endMinutes - startMinutes > policy.maxShiftMinutes) {
    throw validationError({
      endTime: `A shift may not be longer than ${Math.round(policy.maxShiftMinutes / 60)} hours.`,
    });
  }

  return sequelize.transaction(async (transaction) => {
    const employee = await assertEmployeeSchedulable(values.employeeId, transaction, {
      lock: true,
    });
    const existing = await lockShiftsForDate(
      employee.id,
      values.shiftDate,
      transaction
    );
    const conflict = findConflict(existing, startMinutes, endMinutes);
    if (conflict) throw conflictError(conflict);

    const shift = await Shift.create(
      {
        employeeId: employee.id,
        shiftDate: values.shiftDate,
        startTime: minutesToTime(startMinutes),
        endTime: minutesToTime(endMinutes),
        station: values.station,
        status: "scheduled",
        notes: values.notes,
        createdBy: actorId,
      },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "shift.create",
      module: "hr",
      entityType: "shift",
      entityId: shift.id,
      description: `Scheduled ${employee.employeeNo} on ${values.shiftDate} ${minutesToTime(
        startMinutes
      )}–${minutesToTime(endMinutes)}`,
      metadata: {
        employeeId: employee.id,
        shiftDate: values.shiftDate,
        startTime: shift.startTime,
        endTime: shift.endTime,
        station: shift.station,
      },
      req,
      transaction,
    });

    return shift;
  });
}

export async function updateShift({ id, input = {}, actorId = null, req = null } = {}) {
  const { errors, values, startMinutes, endMinutes } = normalizeShiftInput(input);
  if (Object.keys(errors).length) throw validationError(errors);

  const policy = await hrPolicy();
  if (endMinutes - startMinutes > policy.maxShiftMinutes) {
    throw validationError({
      endTime: `A shift may not be longer than ${Math.round(policy.maxShiftMinutes / 60)} hours.`,
    });
  }

  return sequelize.transaction(async (transaction) => {
    const shift = await Shift.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!shift) fail("Shift not found.", 404, "HR_NOT_FOUND");
    if (shift.status === "cancelled") {
      fail("A cancelled shift cannot be edited.", 409, "HR_SHIFT_CANCELLED");
    }
    if (["completed", "absent"].includes(shift.status)) {
      fail("A finished shift cannot be rescheduled.", 409, "HR_SHIFT_FINISHED");
    }

    const employee = await assertEmployeeSchedulable(values.employeeId, transaction, {
      lock: true,
    });
    const existing = await lockShiftsForDate(employee.id, values.shiftDate, transaction);
    const conflict = findConflict(existing, startMinutes, endMinutes, shift.id);
    if (conflict) throw conflictError(conflict);

    const previous = {
      employeeId: shift.employeeId,
      shiftDate: shift.shiftDate,
      startTime: shift.startTime,
      endTime: shift.endTime,
      station: shift.station,
    };

    await shift.update(
      {
        employeeId: employee.id,
        shiftDate: values.shiftDate,
        startTime: minutesToTime(startMinutes),
        endTime: minutesToTime(endMinutes),
        station: values.station,
        notes: values.notes,
      },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "shift.update",
      module: "hr",
      entityType: "shift",
      entityId: shift.id,
      description: `Rescheduled ${employee.employeeNo} on ${values.shiftDate} ${minutesToTime(
        startMinutes
      )}–${minutesToTime(endMinutes)}`,
      metadata: { before: previous, after: { ...values } },
      req,
      transaction,
    });

    return shift;
  });
}

/**
 * Status changes are explicit: a scheduled shift may be completed, marked
 * absent or cancelled; finished states are terminal.
 */
export async function setShiftStatus({
  id,
  status,
  reason = null,
  actorId = null,
  req = null,
} = {}) {
  const allowed = {
    scheduled: ["completed", "absent", "cancelled"],
    completed: [],
    absent: [],
    cancelled: [],
  };

  return sequelize.transaction(async (transaction) => {
    const shift = await Shift.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!shift) fail("Shift not found.", 404, "HR_NOT_FOUND");

    if (!allowed[shift.status] || !allowed[shift.status].includes(status)) {
      fail(
        `A ${shift.status} shift cannot become ${status}.`,
        409,
        "HR_SHIFT_INVALID_TRANSITION"
      );
    }

    const previousStatus = shift.status;
    await shift.update(
      {
        status,
        notes: trimOrNull(reason) || shift.notes,
      },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: status === "cancelled" ? "shift.cancel" : "shift.status_change",
      module: "hr",
      entityType: "shift",
      entityId: shift.id,
      description: `Shift ${shift.id} changed from ${previousStatus} to ${status}`,
      metadata: { previousStatus, status, reason: trimOrNull(reason) },
      req,
      transaction,
    });

    return shift;
  });
}

export async function cancelShift({ id, reason = null, actorId = null, req = null } = {}) {
  return setShiftStatus({ id, status: "cancelled", reason, actorId, req });
}

async function shiftsBetween({ from, to, employeeId = null, includeCancelled = false }) {
  const where = { shiftDate: { [Op.between]: [from, to] } };
  if (!includeCancelled) where.status = { [Op.ne]: "cancelled" };
  if (employeeId) where.employeeId = employeeId;

  return Shift.findAll({
    where,
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
        include: [{ model: Department, as: "department", attributes: ["id", "name"] }],
      },
      { model: User, as: "creator", attributes: ["id", "name"], required: false },
    ],
    order: [
      ["shiftDate", "ASC"],
      ["startTime", "ASC"],
      ["id", "ASC"],
    ],
  });
}

/** Flat list for the Shifts page. */
export async function listShifts({ from, to, employeeId = null } = {}) {
  const start = from || addDays(localDate(), -7);
  const end = to || addDays(localDate(), 21);
  const rows = await shiftsBetween({ from: start, to: end, employeeId, includeCancelled: true });
  return { rows, from: start, to: end };
}

/** Week grid used by the schedule view and by tests. */
export async function weeklySchedule({ weekOf = null, employeeId = null, weekStartsOn = 1 } = {}) {
  const anchor = weekOf && isDateOnly(weekOf) ? weekOf : localDate();
  const from = startOfWeek(anchor, weekStartsOn);
  const to = addDays(from, 6);
  const shifts = await shiftsBetween({
    from,
    to,
    employeeId,
    includeCancelled: true,
  });

  const byDate = new Map(dateRange(from, to).map((date) => [date, []]));
  for (const shift of shifts) {
    const bucket = byDate.get(shift.shiftDate);
    if (bucket) bucket.push(shift);
  }

  const days = dateRange(from, to).map((date) => ({
    date,
    weekday: weekdayName(date),
    isToday: date === localDate(),
    shifts: byDate.get(date),
  }));

  return { from, to, days, shifts, weekStartsOn };
}

export async function upcomingShifts({ employeeId = null, days = 7, limit = 10 } = {}) {
  const from = localDate();
  const to = addDays(from, days);
  const where = {
    shiftDate: { [Op.between]: [from, to] },
    status: "scheduled",
  };
  if (employeeId) where.employeeId = employeeId;

  return Shift.findAll({
    where,
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
      },
    ],
    order: [
      ["shiftDate", "ASC"],
      ["startTime", "ASC"],
    ],
    limit,
  });
}

export async function todayShift(employeeId) {
  return Shift.findOne({
    where: {
      employeeId,
      shiftDate: localDate(),
      status: { [Op.in]: ACTIVE_SHIFT_STATUSES },
    },
    order: [["startTime", "ASC"]],
  });
}

/** Count of scheduled shifts today — used by the HR dashboard. */
export async function scheduledTodayCount() {
  const rows = await sequelize.query(
    "SELECT COUNT(DISTINCT employee_id) AS total FROM `shifts` " +
      "WHERE shift_date = ? AND status = 'scheduled'",
    { replacements: [localDate()], type: QueryTypes.SELECT }
  );
  return Number(rows[0]?.total || 0);
}

export function shiftTimesLabel(shift) {
  if (!shift) return "";
  return `${minutesToTime(timeToMinutes(shift.startTime))}–${minutesToTime(
    timeToMinutes(shift.endTime)
  )}`;
}

