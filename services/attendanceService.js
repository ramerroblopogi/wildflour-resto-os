import { Op } from "sequelize";
import {
  sequelize,
  Employee,
  Attendance,
  Shift,
  LeaveRequest,
  User,
  Department,
  Position,
} from "../models/index.js";
import { recordAudit } from "./auditService.js";
import { getSettings, parseNumber } from "./settingsService.js";
import {
  HR_TIMEZONE,
  localDate,
  localMinutes,
  timeToMinutes,
  minutesToTime,
  hrInstant,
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

    const grossMinutes = Math.max(
      0,
      Math.round((at.getTime() - new Date(record.timeIn).getTime()) / 60000)
    );
    const openBreakMinutes =
      record.breakStartedAt && !record.breakEndedAt
        ? Math.max(
            0,
            Math.round((at.getTime() - new Date(record.breakStartedAt).getTime()) / 60000)
          )
        : 0;
    const breakMinutes = Number(record.breakMinutes || 0) + openBreakMinutes;
    const workedMinutes = Math.max(0, grossMinutes - breakMinutes);
    const scheduledMinutes = Math.max(0, window.end - window.start);
    const overtimeMinutes = Math.max(0, workedMinutes - scheduledMinutes);
    const undertimeMinutes = Math.max(0, window.end - localMinutes(at));

    await record.update(
      {
        timeOut: at,
        workedMinutes,
        undertimeMinutes,
        overtimeMinutes,
        breakMinutes,
        ...(record.breakStartedAt && !record.breakEndedAt ? { breakEndedAt: at } : {}),
      },
      { transaction }
    );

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
        breakMinutes,
        overtimeMinutes,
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
  search = "",
  departmentId = null,
  order = null,
  page = 1,
  pageSize = 25,
  paginate = true,
} = {}) {
  const where = {};
  if (employeeId) where.employeeId = employeeId;
  if (from || to) {
    where.workDate = {};
    if (from) where.workDate[Op.gte] = from;
    if (to) where.workDate[Op.lte] = to;
  }
  if (status && ATTENDANCE_STATUSES.includes(status)) where.status = status;
  if (status === "on_break") {
    where.breakStartedAt = { [Op.ne]: null };
    where.breakEndedAt = null;
    where.timeIn = { [Op.ne]: null };
  }
  if (status === "not_yet") {
    where.timeIn = null;
  }

  const employeeWhere = {};
  const term = String(search || "").trim().slice(0, 60);
  if (term) {
    employeeWhere[Op.or] = [
      { firstName: { [Op.like]: `%${term}%` } },
      { lastName: { [Op.like]: `%${term}%` } },
      { employeeNo: { [Op.like]: `%${term}%` } },
    ];
  }
  if (departmentId) employeeWhere.departmentId = Number(departmentId);
  const narrowedEmployee = Object.keys(employeeWhere).length > 0;

  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const size = Math.min(100, Math.max(5, Number.parseInt(pageSize, 10) || 25));

  const { rows, count } = await Attendance.findAndCountAll({
    where,
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
        where: narrowedEmployee ? employeeWhere : undefined,
        required: narrowedEmployee,
        include: [{ model: Department, as: "department", attributes: ["id", "name"] }],
      },
      { model: Shift, as: "shift", attributes: ["id", "startTime", "endTime", "station"] },
      { model: User, as: "recorder", attributes: ["id", "name"], required: false },
      { model: User, as: "corrector", attributes: ["id", "name"], required: false },
    ],
    order: order && order.length
      ? [...order, ["id", "DESC"]]
      : [
          ["workDate", "DESC"],
          ["id", "DESC"],
        ],
    ...(paginate ? { limit: size, offset: (safePage - 1) * size } : {}),
    distinct: true,
  });

  for (const row of rows) {
    // Plain own property: Sequelize only exposes declared attributes.
    row.displayStatus = recordDisplayStatus(row);
  }

  return {
    rows,
    total: count,
    page: safePage,
    pageSize: size,
    pageCount: Math.max(1, Math.ceil(count / size)),
  };
}

/**
 * Status shown in the UI. "on break" and "not yet timed in" are derived from
 * timestamps so the stored enum never has to change destructively.
 */
export function recordDisplayStatus(record) {
  if (!record) return "not_yet";
  if (!record.timeIn) return record.status === "on_leave" ? "on_leave" : "not_yet";
  if (record.breakStartedAt && !record.breakEndedAt) return "on_break";
  if (!record.timeOut) return record.status;
  return record.status;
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

/**
 * One attendance row with everything the record page needs. Returns null for a
 * bad or unknown id so the caller can redirect with a friendly message.
 */
export async function getAttendanceRecord(id) {
  const recordId = Number.parseInt(id, 10);
  if (!Number.isInteger(recordId) || recordId < 1) return null;

  const record = await Attendance.findByPk(recordId, {
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
        include: [
          { model: Department, as: "department", attributes: ["id", "name"] },
          { model: Position, as: "position", attributes: ["id", "title"] },
        ],
      },
      { model: Shift, as: "shift", attributes: ["id", "startTime", "endTime", "station"] },
      { model: User, as: "recorder", attributes: ["id", "name"], required: false },
      { model: User, as: "corrector", attributes: ["id", "name"], required: false },
    ],
  });
  if (!record) return null;

  record.displayStatus = recordDisplayStatus(record);
  return record;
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

/** Break start. Needs an open clock-in and no other active break. */
export async function startBreak({ employeeId, actorId = null, at = new Date(), req = null } = {}) {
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
      fail("You have already clocked out today.", 409, "HR_ALREADY_CLOCKED_OUT");
    }
    if (record.breakStartedAt && !record.breakEndedAt) {
      fail("A break is already running.", 409, "HR_BREAK_ALREADY_RUNNING");
    }

    await record.update({ breakStartedAt: at, breakEndedAt: null }, { transaction });

    await recordAudit({
      userId: actorId,
      action: "attendance.break_start",
      module: "hr",
      entityType: "attendance",
      entityId: record.id,
      description: `Break started for ${employee.employeeNo} on ${workDate}`,
      metadata: { employeeId: employee.id, workDate, timezone: HR_TIMEZONE },
      req,
      transaction,
    });
    return record;
  });
}

/** Break end. Minutes accrue into `break_minutes` and are removed from work time. */
export async function endBreak({ employeeId, actorId = null, at = new Date(), req = null } = {}) {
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
    if (!record.breakStartedAt || record.breakEndedAt) {
      fail("No break is running.", 409, "HR_NO_ACTIVE_BREAK");
    }

    const minutes = Math.max(
      0,
      Math.round((at.getTime() - new Date(record.breakStartedAt).getTime()) / 60000)
    );
    const breakMinutes = Number(record.breakMinutes || 0) + minutes;

    await record.update({ breakEndedAt: at, breakMinutes }, { transaction });

    await recordAudit({
      userId: actorId,
      action: "attendance.break_end",
      module: "hr",
      entityType: "attendance",
      entityId: record.id,
      description: `Break ended for ${employee.employeeNo} on ${workDate} (${minutes} min)`,
      metadata: { employeeId: employee.id, workDate, minutes, breakMinutes },
      req,
      transaction,
    });
    return record;
  });
}

function toInstant(workDate, value) {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) return value;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return new Date(text);
  return hrInstant(workDate, text);
}

/**
 * HR correction. A reason of at least five characters is mandatory, the
 * before/after values are stored in the audit log, and the row is flagged as
 * corrected so the dashboard and payslip reviews can see it.
 */
export async function correctAttendance({
  attendanceId,
  actorId = null,
  input = {},
  req = null,
} = {}) {
  const reason = String(input.reason || "").trim();
  if (reason.length < 5) {
    fail("A correction reason of at least 5 characters is required.", 422, "HR_REASON_REQUIRED");
  }

  const policy = await hrPolicy();

  return sequelize.transaction(async (transaction) => {
    const record = await Attendance.findByPk(attendanceId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!record) fail("Attendance record not found.", 404, "HR_NOT_FOUND");
    await loadEmployee(record.employeeId, transaction, { lock: true });

    const before = {
      status: record.status,
      timeIn: record.timeIn,
      timeOut: record.timeOut,
      breakMinutes: record.breakMinutes,
    };

    const status = ATTENDANCE_STATUSES.includes(input.status)
      ? input.status
      : record.status;

    let timeIn = input.timeIn === undefined ? record.timeIn : toInstant(record.workDate, input.timeIn);
    let timeOut =
      input.timeOut === undefined ? record.timeOut : toInstant(record.workDate, input.timeOut);

    if (timeOut && !timeIn) {
      fail("A time-out cannot exist without a time-in.", 422, "HR_TIME_OUT_WITHOUT_IN");
    }
    if (timeOut && timeOut <= timeIn) {
      // Overnight shift: the time-out belongs to the next calendar day.
      timeOut = new Date(timeOut.getTime() + 24 * 60 * 60 * 1000);
    }
    if (["present", "late", "half_day"].includes(status) && !timeIn) {
      fail(
        `A ${status.replace("_", " ")} record needs a time-in.`,
        422,
        "HR_TIME_IN_REQUIRED"
      );
    }

    const breakMinutes = Math.max(
      0,
      Number.parseInt(input.breakMinutes, 10) || 0
    );
    if (timeIn && breakMinutes > Math.max(0, Math.round((timeOut || new Date()).getTime() - timeIn.getTime()) / 60000)) {
      fail("Break minutes cannot exceed the time on the clock.", 422, "HR_BREAK_TOO_LONG");
    }

    const shift = record.shiftId
      ? await Shift.findByPk(record.shiftId, { transaction })
      : await scheduledShift(record.employeeId, record.workDate, transaction);
    const window = expectedWindow(shift, policy);

    const lateMinutes = timeIn
      ? Math.max(0, localMinutes(timeIn) - window.start)
      : 0;
    const workedMinutes =
      timeIn && timeOut
        ? Math.max(
            0,
            Math.round((timeOut.getTime() - timeIn.getTime()) / 60000) - breakMinutes
          )
        : null;
    const undertimeMinutes = timeOut
      ? Math.max(0, window.end - localMinutes(timeOut))
      : 0;
    const scheduledMinutes = Math.max(0, window.end - window.start);
    const overtimeMinutes =
      workedMinutes === null ? 0 : Math.max(0, workedMinutes - scheduledMinutes);

    const finalStatus = ["absent", "on_leave"].includes(status)
      ? status
      : lateMinutes > policy.graceMinutes
        ? "late"
        : status === "half_day"
          ? "half_day"
          : "present";

    await record.update(
      {
        status: finalStatus,
        timeIn,
        timeOut,
        breakMinutes,
        lateMinutes,
        undertimeMinutes,
        workedMinutes,
        overtimeMinutes,
        notes: input.notes === undefined ? record.notes : trimOrNull(input.notes),
        isCorrected: true,
        correctedBy: actorId,
        correctionReason: reason.slice(0, 255),
      },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "attendance.correct",
      module: "hr",
      entityType: "attendance",
      entityId: record.id,
      description: `Corrected attendance #${record.id} for ${record.workDate}: ${reason}`,
      metadata: {
        reason,
        before,
        after: {
          status: finalStatus,
          timeIn,
          timeOut,
          breakMinutes,
          lateMinutes,
          undertimeMinutes,
          workedMinutes,
          overtimeMinutes,
        },
        timezone: policy.timezone,
      },
      req,
      transaction,
    });

    return record;
  });
}

/** End instant of a shift, rolling to the next day for overnight shifts. */
function shiftEndInstant(workDate, shift) {
  if (!shift) return null;
  const start = timeToMinutes(shift.startTime);
  const end = timeToMinutes(shift.endTime);
  const endDate = end <= start ? addDays(workDate, 1) : workDate;
  return hrInstant(endDate, end);
}

/**
 * Main-dashboard roster for one date: every active employee, their stored
 * record (if any), their schedule and approved leave, plus the derived status.
 * "Absent" only means a scheduled shift whose end has passed with no clock-in
 * and no approved leave; everyone else is "not yet timed in".
 */
export async function attendanceRoster({
  date = localDate(),
  search = "",
  status = "",
  departmentId = null,
  sort = null,
  now = new Date(),
} = {}) {
  const [employees, records, shifts, leaves] = await Promise.all([
    Employee.findAll({
      where: { status: { [Op.ne]: "inactive" } },
      attributes: [
        "id",
        "employeeNo",
        "firstName",
        "lastName",
        "departmentId",
        "positionId",
        "status",
      ],
      include: [
        { model: Department, as: "department", attributes: ["id", "name"] },
        { model: Position, as: "position", attributes: ["id", "title"] },
      ],
      order: [
        ["lastName", "ASC"],
        ["firstName", "ASC"],
      ],
      limit: 1000,
    }),
    Attendance.findAll({ where: { workDate: date } }),
    Shift.findAll({
      where: { shiftDate: date, status: "scheduled" },
      attributes: ["id", "employeeId", "startTime", "endTime", "station", "status"],
      order: [
        ["startTime", "ASC"],
        ["id", "ASC"],
      ],
    }),
    LeaveRequest.findAll({
      where: {
        status: "approved",
        startDate: { [Op.lte]: date },
        endDate: { [Op.gte]: date },
      },
      attributes: ["id", "employeeId", "leaveType"],
    }),
  ]);

  const recordByEmployee = new Map(records.map((row) => [row.employeeId, row]));
  const shiftByEmployee = new Map();
  for (const shift of shifts) {
    if (!shiftByEmployee.has(shift.employeeId)) shiftByEmployee.set(shift.employeeId, shift);
  }
  const leaveByEmployee = new Map(leaves.map((row) => [row.employeeId, row]));

  const rows = employees.map((employee) => {
    const record = recordByEmployee.get(employee.id) || null;
    const shift = shiftByEmployee.get(employee.id) || null;
    const leave = leaveByEmployee.get(employee.id) || null;

    let derived = record ? recordDisplayStatus(record) : null;
    if (!record || !record.timeIn) {
      if (leave) derived = "on_leave";
      else if (shift) {
        const end = shiftEndInstant(date, shift);
        const finished = end && now >= end;
        derived = finished ? "absent" : "not_yet";
      } else {
        derived = leave ? "on_leave" : "not_yet";
      }
    }

    return {
      employee,
      record,
      shift,
      leave,
      status: derived,
      timeIn: record?.timeIn || null,
      timeOut: record?.timeOut || null,
      workedMinutes: record?.workedMinutes ?? null,
      breakMinutes: record?.breakMinutes ?? 0,
      lateMinutes: record?.lateMinutes ?? 0,
    };
  });

  const summary = {
    totalEmployees: rows.length,
    present: 0,
    late: 0,
    absent: 0,
    notYetTimedIn: 0,
    onBreak: 0,
    onLeave: 0,
    halfDay: 0,
  };
  for (const row of rows) {
    if (row.status === "present") summary.present += 1;
    else if (row.status === "late") summary.late += 1;
    else if (row.status === "absent") summary.absent += 1;
    else if (row.status === "on_break") summary.onBreak += 1;
    else if (row.status === "on_leave") summary.onLeave += 1;
    else if (row.status === "half_day") summary.halfDay += 1;
    else summary.notYetTimedIn += 1;
  }

  const term = String(search || "").trim().toLowerCase();
  let filtered = rows.filter((row) => {
    if (departmentId && Number(row.employee.departmentId) !== Number(departmentId)) {
      return false;
    }
    if (status && row.status !== status) return false;
    if (!term) return true;
    return `${row.employee.firstName} ${row.employee.lastName} ${row.employee.employeeNo}`
      .toLowerCase()
      .includes(term);
  });

  const key = sort?.key || "employee";
  const direction = sort?.dir === "asc" ? 1 : -1;
  const comparable = {
    employee: (row) => `${row.employee.lastName} ${row.employee.firstName}`.toLowerCase(),
    employeeNo: (row) => String(row.employee.employeeNo || ""),
    department: (row) => String(row.employee.department?.name || "").toLowerCase(),
    timeIn: (row) => (row.timeIn ? new Date(row.timeIn).getTime() : 0),
    status: (row) => String(row.status),
    worked: (row) => Number(row.workedMinutes || 0),
  };
  const pick = comparable[key] || comparable.employee;
  filtered = [...filtered].sort((a, b) => {
    const left = pick(a);
    const right = pick(b);
    if (left < right) return -1 * direction;
    if (left > right) return 1 * direction;
    return 0;
  });

  return { date, rows: filtered, allRows: rows, summary };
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
  startBreak,
  endBreak,
  correctAttendance,
  attendanceRoster,
  recordDisplayStatus,
  ATTENDANCE_STATUSES,
};
