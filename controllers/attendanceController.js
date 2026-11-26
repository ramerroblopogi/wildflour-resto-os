import { can } from "../middleware/auth.js";
import {
  attendanceSummary,
  clockIn,
  clockOut,
  listAttendance,
} from "../services/attendanceService.js";
import { activeEmployeeOptions } from "../services/employeeService.js";
import { requireSelfEmployee } from "../services/hrScope.js";
import { localTime, startOfWeek, addDays, localDate } from "../services/hrTime.js";
import { HrError, optionalId } from "../services/hrValidation.js";
import { done, paginationLinks } from "./hrHelpers.js";

export const index = async (req, res) => {
  const today = localDate();
  const defaultFrom = startOfWeek(today, 1);
  const from = req.query.from || defaultFrom;
  const to = req.query.to || addDays(from, 6);
  const status = req.query.status || "";
  const employeeId = optionalId(req.query.employeeId);

  const [list, summary, employees] = await Promise.all([
    listAttendance({
      employeeId,
      from,
      to,
      status,
      page: req.query.page || 1,
      pageSize: 25,
    }),
    attendanceSummary({ from, to }),
    activeEmployeeOptions(),
  ]);

  return res.render("hr/attendance/index", {
    title: "Attendance",
    canCreate: can(req.user, "hr", "create"),
    canUpdate: can(req.user, "hr", "update"),
    rows: list.rows,
    total: list.total,
    employees,
    summary,
    filters: { from, to, status, employeeId: employeeId || "" },
    statuses: ["present", "late", "absent", "half_day", "on_leave"],
    pagination: paginationLinks({
      basePath: "/hr/attendance",
      query: req.query,
      page: list.page,
      pageCount: list.pageCount,
    }),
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

export default { index, clockInAction, clockOutAction };
