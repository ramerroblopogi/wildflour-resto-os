import { Op } from "sequelize";
import {
  sequelize,
  Employee,
  Attendance,
  Shift,
  LeaveRequest,
  User,
  Department,
} from "../models/index.js";
import { recordAudit } from "./auditService.js";
import { getSettings, parseNumber } from "./settingsService.js";
import {
  HR_TIMEZONE,
  localDate,
  localMinutes,
  timeToMinutes,
  minutesToTime,
  addDays,
  dateRange,
} from "./hrTime.js";
import { fail, trimOrNull } from "./hrValidation.js";

export const ATTENDANCE_STATUSES = ["present", "late", "absent", "half_day", "on_leave"];
const ACTIVE_ATTENDANCE_STATUSES = ["present", "late", "half_day", "on_leave"];

/** Server-side attendance policy, read from `settings` on every request. */
export async function hrPolicy() {
  const settings = await getSettings([
    "hr_timezone",
    "hr_work_start",
    "hr_work_end",
    "hr_grace_minutes",
    "hr_week_starts_on",
    "hr_max_shift_minutes",
  ]);
  return {
    timezone: settings.hr_timezone || HR_TIMEZONE,
    workStart: settings.hr_work_start || "09:00",
    workEnd: settings.hr_work_end || "18:00",
    graceMinutes: parseNumber(settings.hr_grace_minutes, 5),
    weekStartsOn: parseNumber(settings.hr_week_starts_on, 1),
    maxShiftMinutes: parseNumber(settings.hr_max_shift_minutes, 720),
  };
}

/**
 * Loads the employee row. With `lock`, the row is taken FOR UPDATE so that all
 * HR writes for one employee serialise on the same stable row — this is what
 * makes "no attendance row exists yet" a safe check under concurrency.
 */
async function loadEmployee(employeeId, transaction = null, { lock = false } = {}) {
  const employee = await Employee.findByPk(employeeId, {
    transaction,
    ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!employee) fail("Employee not found.", 404, "HR_NOT_FOUND");
  return employee;
}

/**
 * The shift that defines "on time" for a date. A cancelled shift is not a
 * schedule expectation, so it is ignored.
 */
export async function scheduledShift(employeeId, workDate, transaction = null) {
  return Shift.findOne({
    where: {
      employeeId,
      shiftDate: workDate,
      status: { [Op.in]: ["scheduled", "completed"] },
    },
    order: [
      ["startTime", "ASC"],
      ["id", "ASC"],
    ],
    transaction,
    ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
  });
}

function expectedWindow(shift, policy) {
  if (shift) {
    return {
      start: timeToMinutes(shift.startTime),
      end: timeToMinutes(shift.endTime),
    };
  }
  return {
    start: timeToMinutes(policy.workStart),
    end: timeToMinutes(policy.workEnd),
  };
}

async function approvedLeaveCovering(employeeId, workDate, transaction = null) {
  return LeaveRequest.findOne({
    where: {
      employeeId,
      status: "approved",
      startDate: { [Op.lte]: workDate },
      endDate: { [Op.gte]: workDate },
    },
    transaction,
  });
}

/**
 * Clock in. One row per employee per business date is enforced by a UNIQUE
 * index and by a row lock, so two simultaneous submissions cannot both win.
 */
export async function clockIn({
  employeeId,
  actorId = null,
  at = new Date(),
  notes = null,
  req = null,
} = {}) {
  const policy = await hrPolicy();
  const workDate = localDate(at);

  try {
    return await sequelize.transaction(async (transaction) => {
    const employee = await loadEmployee(employeeId, transaction, { lock: true });
    if (employee.status === "inactive") {
      fail("An inactive employee cannot clock in.", 409, "HR_EMPLOYEE_INACTIVE");
    }

    const existing = await Attendance.findOne({
      where: { employeeId: employee.id, workDate },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (existing) {
      fail(
        existing.timeIn
          ? `You already clocked in today at ${minutesToTime(localMinutes(existing.timeIn))}.`
          : "A record already exists for today, so a new clock-in was not created.",
        409,
        "HR_ATTENDANCE_DUPLICATE"
      );
    }

    const leave = await approvedLeaveCovering(employee.id, workDate, transaction);
    if (leave) {
      fail(
        "You are on approved leave today. Cancel the leave before clocking in.",
        409,
        "HR_ON_APPROVED_LEAVE"
      );
    }

    const shift = await scheduledShift(employee.id, workDate, transaction);
    const window = expectedWindow(shift, policy);
    const actualMinutes = localMinutes(at);
    const lateMinutes = Math.max(0, actualMinutes - window.start);
    const status = lateMinutes > policy.graceMinutes ? "late" : "present";

    const record = await Attendance.create(
      {
        employeeId: employee.id,
        workDate,
        timeIn: at,
        status,
        notes: trimOrNull(notes),
        recordedBy: actorId,
        shiftId: shift ? shift.id : null,
        lateMinutes,
        undertimeMinutes: 0,
      },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "attendance.clock_in",
      module: "hr",
      entityType: "attendance",
      entityId: record.id,
      description: `Clock-in for ${employee.employeeNo} on ${workDate} (${
        status === "late" ? `${lateMinutes} min late` : "on time"
      })`,
      metadata: {
        employeeId: employee.id,
        workDate,
        status,
        lateMinutes,
        scheduledStart: minutesToTime(window.start),
        shiftId: record.shiftId,
        graceMinutes: policy.graceMinutes,
        timezone: policy.timezone,
      },
      req,
      transaction,
    });

    return record;
    });
  } catch (error) {
    if (error?.name === "SequelizeUniqueConstraintError") {
      fail(
        "You already clocked in today.",
        409,
        "HR_ATTENDANCE_DUPLICATE"
      );
    }
    throw error;
  }
}

export async function clockOut({
  employeeId,
  actorId = null,
  at = new Date(),
  req = null,
} = {}) {
  const policy = await hrPolicy();
  const workDate = localDate(at);

  return sequelize.transaction(async (transaction) => {
    const employee = await loadEmployee(employeeId, transaction, { lock: true });

    const record = await Attendance.findOne({
      where: { employeeId: employee.id, workDate },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!record || !record.timeIn) {
      fail("You have not clocked in today.", 409, "HR_NO_CLOCK_IN");
    }
    if (record.timeOut) {
      fail(
        `You already clocked out today at ${minutesToTime(localMinutes(record.timeOut))}.`,
        409,
        "HR_ATTENDANCE_DUPLICATE"
      );
    }

    const shift = record.shiftId
      ? await Shift.findByPk(record.shiftId, { transaction })
      : await scheduledShift(employee.id, workDate, transaction);
    const window = expectedWindow(shift, policy);

    const workedMinutes = Math.max(
      0,
      Math.round((at.getTime() - new Date(record.timeIn).getTime()) / 60000)
    );
    const undertimeMinutes = Math.max(0, window.end - localMinutes(at));

    await record.update({ timeOut: at, workedMinutes, undertimeMinutes }, { transaction });

    await recordAudit({
      userId: actorId,
      action: "attendance.clock_out",
      module: "hr",
      entityType: "attendance",
      entityId: record.id,
      description:
        `Clock-out for ${employee.employeeNo} on ${workDate} ` +
        `(${workedMinutes} min worked, ${undertimeMinutes} min undertime)`,
      metadata: {
        employeeId: employee.id,
        workDate,
        workedMinutes,
        undertimeMinutes,
        scheduledEnd: minutesToTime(window.end),
        timezone: policy.timezone,
      },
      req,
      transaction,
    });

    return record;
  });
}

/**
 * Absence is derived, never fabricated: an employee is absent on a date when a
 * shift is scheduled, no attendance row records a clock-in, and no approved
 * leave covers the date.
 */
export async function derivedAbsences(workDate) {
  const shifts = await Shift.findAll({
    where: { shiftDate: workDate, status: "scheduled" },
    attributes: ["employeeId"],
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName", "status"],
        where: { status: { [Op.ne]: "inactive" } },
        required: true,
      },
    ],
  });
  if (!shifts.length) return [];

  const employeeIds = [...new Set(shifts.map((shift) => shift.employeeId))];

  const [records, leaves] = await Promise.all([
    Attendance.findAll({
      where: { employeeId: { [Op.in]: employeeIds }, workDate },
      attributes: ["employeeId", "status", "timeIn"],
    }),
    LeaveRequest.findAll({
      where: {
        employeeId: { [Op.in]: employeeIds },
        status: "approved",
        startDate: { [Op.lte]: workDate },
        endDate: { [Op.gte]: workDate },
      },
      attributes: ["employeeId"],
    }),
  ]);

  const accountedFor = new Set(leaves.map((leave) => leave.employeeId));
  for (const record of records) {
    if (record.timeIn || ACTIVE_ATTENDANCE_STATUSES.includes(record.status)) {
      accountedFor.add(record.employeeId);
    }
  }

  const absent = new Map();
  for (const shift of shifts) {
    if (accountedFor.has(shift.employeeId) || absent.has(shift.employeeId)) continue;
    absent.set(shift.employeeId, shift.employee);
  }
  return [...absent.values()];
}

/** Distinct employees with approved leave covering the date. */
export async function employeesOnApprovedLeave(workDate) {
  const rows = await LeaveRequest.findAll({
    where: {
      status: "approved",
      startDate: { [Op.lte]: workDate },
      endDate: { [Op.gte]: workDate },
    },
    attributes: ["employeeId"],
    group: ["employeeId"],
  });
  return rows.length;
}

export async function attendanceTotals(workDate) {
  const [present, late, absentList, onLeave] = await Promise.all([
    Attendance.count({
      where: {
        workDate,
        timeIn: { [Op.ne]: null },
        status: { [Op.in]: ACTIVE_ATTENDANCE_STATUSES },
      },
    }),
    Attendance.count({ where: { workDate, lateMinutes: { [Op.gt]: 0 } } }),
    derivedAbsences(workDate),
    employeesOnApprovedLeave(workDate),
  ]);
  return { present, late, absent: absentList.length, onLeave, absentEmployees: absentList };
}

export async function listAttendance({
  employeeId = null,
  from = null,
  to = null,
  status = "",
  page = 1,
  pageSize = 25,
} = {}) {
  const where = {};
  if (employeeId) where.employeeId = employeeId;
  if (from || to) {
    where.workDate = {};
    if (from) where.workDate[Op.gte] = from;
    if (to) where.workDate[Op.lte] = to;
  }
  if (status && ATTENDANCE_STATUSES.includes(status)) where.status = status;

  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const size = Math.min(100, Math.max(5, Number.parseInt(pageSize, 10) || 25));

  const { rows, count } = await Attendance.findAndCountAll({
    where,
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
        include: [{ model: Department, as: "department", attributes: ["id", "name"] }],
      },
      { model: Shift, as: "shift", attributes: ["id", "startTime", "endTime", "station"] },
      { model: User, as: "recorder", attributes: ["id", "name"], required: false },
    ],
    order: [
      ["workDate", "DESC"],
      ["id", "DESC"],
    ],
    limit: size,
    offset: (safePage - 1) * size,
    distinct: true,
  });

  return {
    rows,
    total: count,
    page: safePage,
    pageSize: size,
    pageCount: Math.max(1, Math.ceil(count / size)),
  };
}

/**
 * Daily buckets for a date range.
 *
 * `present`, `late` and `halfDay` count stored attendance rows.
 * `onLeave` is the number of employees with approved leave that day.
 * `absent` is derived: scheduled employees with no clock-in and no leave.
 */
export async function attendanceSummary({ from, to }) {
  const days = dateRange(from, to);
  if (!days.length) {
    return { days: [], totals: { present: 0, late: 0, absent: 0, onLeave: 0 } };
  }

  const [records, scheduled, leaves] = await Promise.all([
    Attendance.findAll({
      where: { workDate: { [Op.between]: [from, to] } },
      attributes: ["workDate", "employeeId", "status", "timeIn", "lateMinutes", "workedMinutes"],
    }),
    Shift.findAll({
      where: { shiftDate: { [Op.between]: [from, to] }, status: "scheduled" },
      attributes: ["shiftDate", "employeeId"],
    }),
    LeaveRequest.findAll({
      where: {
        status: "approved",
        startDate: { [Op.lte]: to },
        endDate: { [Op.gte]: from },
      },
      attributes: ["startDate", "endDate", "employeeId"],
    }),
  ]);

  const byDate = new Map(
    days.map((date) => [
      date,
      {
        date,
        present: 0,
        late: 0,
        absent: 0,
        onLeave: 0,
        halfDay: 0,
        scheduled: 0,
        workedMinutes: 0,
        lateMinutes: 0,
        _leave: new Set(),
        _scheduled: new Set(),
        _clocked: new Set(),
      },
    ])
  );

  for (const leave of leaves) {
    for (const date of days) {
      if (date >= leave.startDate && date <= leave.endDate) {
        byDate.get(date)._leave.add(leave.employeeId);
      }
    }
  }

  for (const shift of scheduled) {
    const bucket = byDate.get(shift.shiftDate);
    if (!bucket) continue;
    bucket._scheduled.add(shift.employeeId);
    bucket.scheduled += 1;
  }

  for (const record of records) {
    const bucket = byDate.get(record.workDate);
    if (!bucket) continue;
    if (record.timeIn) bucket._clocked.add(record.employeeId);
    if (record.status === "present") bucket.present += 1;
    if (record.status === "late") bucket.late += 1;
    if (record.status === "half_day") bucket.halfDay += 1;
    if (record.status === "on_leave") bucket.onLeave += 1;
    if (record.status === "absent") bucket.absent += 1;
    bucket.workedMinutes += Number(record.workedMinutes || 0);
    bucket.lateMinutes += Number(record.lateMinutes || 0);
  }

  for (const date of days) {
    const bucket = byDate.get(date);
    bucket.onLeave = Math.max(bucket.onLeave, bucket._leave.size);
    for (const employeeId of bucket._scheduled) {
      if (bucket._leave.has(employeeId) || bucket._clocked.has(employeeId)) continue;
      bucket.absent += 1;
    }
    delete bucket._leave;
    delete bucket._scheduled;
    delete bucket._clocked;
  }

  const dayList = [...byDate.values()];
  const totals = {
    present: 0,
    late: 0,
    absent: 0,
    onLeave: 0,
    workedMinutes: 0,
    lateMinutes: 0,
  };
  for (const bucket of dayList) {
    totals.present += bucket.present;
    totals.late += bucket.late;
    totals.absent += bucket.absent;
    totals.onLeave += bucket.onLeave;
    totals.workedMinutes += bucket.workedMinutes;
    totals.lateMinutes += bucket.lateMinutes;
  }

  return { days: dayList, totals };
}

/** Today's row plus recent attendance rows, for the self-service page. */
export async function myAttendance(employeeId, { days = 14 } = {}) {
  const today = localDate();
  const from = addDays(today, -(days - 1));
  const [records, todayRecord] = await Promise.all([
    Attendance.findAll({
      where: { employeeId, workDate: { [Op.between]: [from, today] } },
      order: [
        ["workDate", "DESC"],
        ["id", "DESC"],
      ],
      limit: days,
    }),
    Attendance.findOne({ where: { employeeId, workDate: today } }),
  ]);
  return { today: todayRecord, records, from, to: today };
}

export default {
  hrPolicy,
  clockIn,
  clockOut,
  listAttendance,
  attendanceSummary,
  derivedAbsences,
  employeesOnApprovedLeave,
  attendanceTotals,
  myAttendance,
  scheduledShift,
  ATTENDANCE_STATUSES,
};
