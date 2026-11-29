import { can } from "../middleware/auth.js";
import {
  attendanceSummary,
  clockIn,
  clockOut,
  correctAttendance,
  endBreak,
  getAttendanceRecord,
  listAttendance,
  startBreak,
} from "../services/attendanceService.js";
import { activeEmployeeOptions } from "../services/employeeService.js";
import { requireSelfEmployee } from "../services/hrScope.js";
import { localDate, localTime, startOfWeek, addDays } from "../services/hrTime.js";
import { HrError, optionalId } from "../services/hrValidation.js";
import { buildSort } from "../services/sorting.js";
import { toCsv } from "../services/csvService.js";
import { done, paginationLinks } from "./hrHelpers.js";

export const ATTENDANCE_FILTER_STATUSES = [
  "present",
  "late",
  "absent",
  "half_day",
  "on_leave",
  "on_break",
  "not_yet",
];

const SORTABLE = {
  date: { order: (dir) => [["workDate", dir.toUpperCase()]] },
  employee: { order: (dir) => [["employee", "lastName", dir.toUpperCase()]] },
  timeIn: { order: (dir) => [["timeIn", dir.toUpperCase()]] },
  status: { order: (dir) => [["status", dir.toUpperCase()]] },
  worked: { order: (dir) => [["workedMinutes", dir.toUpperCase()]] },
  late: { order: (dir) => [["lateMinutes", dir.toUpperCase()]] },
};

function filtersFrom(query) {
  return {
    from: query.from || "",
    to: query.to || "",
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(query.date || "")) ? String(query.date) : "",
    status: ATTENDANCE_FILTER_STATUSES.includes(query.status) ? query.status : "",
    employeeId: optionalId(query.employeeId) || "",
    q: String(query.q || "").slice(0, 60),
    departmentId: optionalId(query.departmentId) || "",
  };
}

/** The visible "Sort by" control maps to the same whitelisted sort keys. */
export const SORT_PRESETS = {
  name_asc: { key: "employee", dir: "asc" },
  name_desc: { key: "employee", dir: "desc" },
  date_desc: { key: "date", dir: "desc" },
  date_asc: { key: "date", dir: "asc" },
};

function sortQuery(query) {
  const preset = SORT_PRESETS[String(query.sortBy || "")];
  return preset ? { ...query, sort: preset.key, dir: preset.dir } : query;
}

function rangeFrom(filters, today) {
  if (filters.date) return { from: filters.date, to: filters.date };
  const from = filters.from || startOfWeek(today, 1);
  const to = filters.to || addDays(from, 6);
  return { from, to };
}

export const index = async (req, res) => {
  const today = localDate();
  const filters = filtersFrom(req.query);
  const { from, to } = rangeFrom(filters, today);

  const sort = buildSort({
    basePath: "/hr/attendance",
    query: sortQuery(req.query),
    allowed: SORTABLE,
    defaultKey: "date",
    defaultDir: "desc",
  });

  const [list, todaySummary, employees] = await Promise.all([
    listAttendance({
      employeeId: filters.employeeId || null,
      from,
      to,
      status: filters.status,
      search: filters.q,
      departmentId: filters.departmentId || null,
      order: sort.order,
      page: req.query.page || 1,
      pageSize: 25,
    }),
    attendanceSummary({ from: today, to: today }),
    activeEmployeeOptions(),
  ]);

  const todayTotals = todaySummary.totals;

  return res.render("hr/attendance/index", {
    title: "Attendance",
    canCreate: can(req.user, "hr", "create"),
    canUpdate: can(req.user, "hr", "update"),
    rows: list.rows,
    total: list.total,
    employees,
    today: {
      present: todayTotals.present,
      late: todayTotals.late,
      absent: todayTotals.absent,
    },
    filters: { ...filters, from, to },
    statuses: ATTENDANCE_FILTER_STATUSES,
    sort,
    pagination: paginationLinks({
      basePath: "/hr/attendance",
      query: req.query,
      page: list.page,
      pageCount: list.pageCount,
    }),
  });
};

/** One attendance record plus the correction form, opened from the Actions menu. */
export const show = async (req, res) => {
  const record = await getAttendanceRecord(req.params.id);
  if (!record) {
    req.flash("error_msg", "That attendance record could not be found.");
    return res.redirect("/hr/attendance");
  }

  return res.render("hr/attendance/show", {
    title: `Attendance · ${record.employee.firstName} ${record.employee.lastName}`,
    record,
    canUpdate: can(req.user, "hr", "update"),
    statuses: ATTENDANCE_FILTER_STATUSES,
  });
};

export const clockInAction = async (req, res) => {
  let employee;
  try {
    employee = requireSelfEmployee(req.user);
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/dashboard");
    }
    throw error;
  }

  try {
    const record = await clockIn({
      employeeId: employee.id,
      actorId: req.user.id,
      at: new Date(),
      notes: req.body.notes,
      req,
    });
    return done(
      req,
      res,
      "success_msg",
      `Clocked in at ${localTime(record.timeIn)}.`,
      "/hr/me"
    );
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/me");
    }
    throw error;
  }
};

export const clockOutAction = async (req, res) => {
  let employee;
  try {
    employee = requireSelfEmployee(req.user);
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/dashboard");
    }
    throw error;
  }

  try {
    const record = await clockOut({
      employeeId: employee.id,
      actorId: req.user.id,
      at: new Date(),
      req,
    });
    return done(
      req,
      res,
      "success_msg",
      `Clocked out at ${localTime(record.timeOut)} (${record.workedMinutes} min worked).`,
      "/hr/me"
    );
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/me");
    }
    throw error;
  }
};

export const breakStartAction = async (req, res) => {
  try {
    const employee = requireSelfEmployee(req.user);
    await startBreak({ employeeId: employee.id, actorId: req.user.id, req });
    return done(req, res, "success_msg", "Break started.", "/hr/me");
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/me");
    }
    throw error;
  }
};

export const breakEndAction = async (req, res) => {
  try {
    const employee = requireSelfEmployee(req.user);
    const record = await endBreak({ employeeId: employee.id, actorId: req.user.id, req });
    return done(
      req,
      res,
      "success_msg",
      `Break ended (${record.breakMinutes} min recorded today).`,
      "/hr/me"
    );
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/me");
    }
    throw error;
  }
};

/** HR correction with a mandatory reason; audited before/after. */
export const correctAction = async (req, res) => {
  const back = req.get("referer") || "/hr/attendance";
  try {
    await correctAttendance({
      attendanceId: req.params.id,
      actorId: req.user.id,
      input: {
        status: req.body.status,
        timeIn: req.body.timeIn === "" ? null : req.body.timeIn,
        timeOut: req.body.timeOut === "" ? null : req.body.timeOut,
        breakMinutes: req.body.breakMinutes,
        notes: req.body.notes,
        reason: req.body.reason,
      },
      req,
    });
    req.flash("success_msg", "Attendance corrected and logged.");
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, back);
    }
    throw error;
  }
  return res.redirect(back);
};

export const exportCsv = async (req, res) => {
  const filters = filtersFrom(req.query);
  const today = localDate();
  const from = filters.from || startOfWeek(today, 1);
  const to = filters.to || addDays(from, 6);
  const sort = buildSort({
    basePath: "/hr/attendance/export.csv",
    query: req.query,
    allowed: SORTABLE,
    defaultKey: "date",
    defaultDir: "desc",
  });

  const list = await listAttendance({
    employeeId: filters.employeeId || null,
    from,
    to,
    status: filters.status,
    search: filters.q,
    departmentId: filters.departmentId || null,
    order: sort.order,
    paginate: false,
  });

  const clock = (value) => (value ? `${localDate(value)} ${localTime(value)}` : "");
  const csv = toCsv(
    [
      "Work date",
      "Employee no",
      "Employee",
      "Department",
      "Time in",
      "Break start",
      "Break end",
      "Time out",
      "Break minutes",
      "Worked minutes",
      "Late minutes",
      "Undertime minutes",
      "Overtime minutes",
      "Status",
      "Corrected",
      "Correction reason",
      "Recorded by",
      "Notes",
    ],
    list.rows.map((row) => [
      row.workDate,
      row.employee?.employeeNo || "",
      `${row.employee?.lastName || ""}, ${row.employee?.firstName || ""}`,
      row.employee?.department?.name || "",
      clock(row.timeIn),
      clock(row.breakStartedAt),
      clock(row.breakEndedAt),
      clock(row.timeOut),
      row.breakMinutes,
      row.workedMinutes ?? "",
      row.lateMinutes,
      row.undertimeMinutes,
      row.overtimeMinutes,
      row.displayStatus || row.status,
      row.isCorrected ? "yes" : "no",
      row.correctionReason || "",
      row.recorder?.name || "Self",
      row.notes || "",
    ])
  );

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="attendance-${from}-to-${to}.csv"`
  );
  return res.send(csv);
};

export default {
  index,
  show,
  clockInAction,
  clockOutAction,
  breakStartAction,
  breakEndAction,
  correctAction,
  exportCsv,
};
