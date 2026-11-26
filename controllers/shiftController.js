import { can } from "../middleware/auth.js";
import {
  listShifts,
  weeklySchedule,
  createShift,
  updateShift,
  cancelShift,
  setShiftStatus,
  SHIFT_STATUSES,
} from "../services/shiftService.js";
import { activeEmployeeOptions } from "../services/employeeService.js";
import { hrPolicy } from "../services/attendanceService.js";
import { localDate, addDays } from "../services/hrTime.js";
import { HrError, optionalId } from "../services/hrValidation.js";
import { done, formFailure, plain } from "./hrHelpers.js";
import { Shift } from "../models/index.js";

async function shiftFormPayload(req, extra = {}) {
  const [employeeRows, policy] = await Promise.all([activeEmployeeOptions(), hrPolicy()]);
  const form = extra.form || {};
  const employees = employeeRows.map((employee) => ({
    ...plain(employee),
    selected: String(employee.id) === String(form.employeeId ?? ""),
  }));
  return {
    employees,
    policy,
    statuses: SHIFT_STATUSES,
    canCreate: can(req.user, "hr", "create"),
    canUpdate: can(req.user, "hr", "update"),
    ...extra,
  };
}

export const index = async (req, res) => {
  const from = req.query.from || addDays(localDate(), -7);
  const to = req.query.to || addDays(localDate(), 21);
  const employeeId = optionalId(req.query.employeeId);

  const [list, employees, policy] = await Promise.all([
    listShifts({ from, to, employeeId }),
    activeEmployeeOptions(),
    hrPolicy(),
  ]);

  return res.render("hr/shifts/index", {
    title: "Shifts",
    canCreate: can(req.user, "hr", "create"),
    canUpdate: can(req.user, "hr", "update"),
    shifts: list.rows,
    employees,
    policy,
    filters: { from, to, employeeId: employeeId || "" },
  });
};

export const schedule = async (req, res) => {
  const policy = await hrPolicy();
  const weekOf = req.query.weekOf || localDate();
  const employeeId = optionalId(req.query.employeeId);

  const [week, employees] = await Promise.all([
    weeklySchedule({ weekOf, employeeId, weekStartsOn: policy.weekStartsOn }),
    activeEmployeeOptions(),
  ]);

  return res.render("hr/shifts/schedule", {
    title: "Weekly schedule",
    canCreate: can(req.user, "hr", "create"),
    canUpdate: can(req.user, "hr", "update"),
    week,
    employees,
    policy,
    filters: { employeeId: employeeId || "" },
    previousWeek: `/hr/shifts/schedule?weekOf=${addDays(week.from, -7)}`,
    nextWeek: `/hr/shifts/schedule?weekOf=${addDays(week.from, 7)}`,
  });
};

export const newShift = async (req, res) => {
  const payload = await shiftFormPayload(req, {
    title: "Schedule a shift",
    mode: "create",
    form: { shiftDate: req.query.date || localDate() },
    errors: {},
    errorMessage: null,
  });
  return res.render("hr/shifts/form", payload);
};

export const create = async (req, res) => {
  try {
    const shift = await createShift({ input: req.body, actorId: req.user.id, req });
    return done(req, res, "success_msg", "Shift scheduled.", `/hr/shifts/schedule?weekOf=${shift.shiftDate}`);
  } catch (error) {
    const failure = formFailure(error, { form: req.body });
    const payload = await shiftFormPayload(req, {
      title: "Schedule a shift",
      mode: "create",
      ...failure.view,
    });
    return res.status(failure.status).render("hr/shifts/form", payload);
  }
};

export const edit = async (req, res) => {
  const id = optionalId(req.params.id);
  const shift = id ? await Shift.findByPk(id) : null;
  if (!shift) throw new HrError("Shift not found.", { status: 404 });

  const payload = await shiftFormPayload(req, {
    title: "Edit shift",
    mode: "edit",
    shift,
    form: plain(shift),
    errors: {},
    errorMessage: null,
  });
  return res.render("hr/shifts/form", payload);
};

export const update = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Shift not found.", { status: 404 });

  try {
    const shift = await updateShift({ id, input: req.body, actorId: req.user.id, req });
    return done(req, res, "success_msg", "Shift updated.", `/hr/shifts/schedule?weekOf=${shift.shiftDate}`);
  } catch (error) {
    const failure = formFailure(error, { form: { ...req.body, id } });
    const payload = await shiftFormPayload(req, {
      title: "Edit shift",
      mode: "edit",
      ...failure.view,
    });
    return res.status(failure.status).render("hr/shifts/form", payload);
  }
};

export const cancel = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Shift not found.", { status: 404 });

  try {
    await cancelShift({ id, reason: req.body.reason, actorId: req.user.id, req });
    return done(req, res, "success_msg", "Shift cancelled.", "/hr/shifts");
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/shifts");
    }
    throw error;
  }
};

export const changeStatus = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Shift not found.", { status: 404 });

  const status = String(req.body.status || "");
  try {
    await setShiftStatus({
      id,
      status,
      reason: req.body.reason,
      actorId: req.user.id,
      req,
    });
    return done(req, res, "success_msg", `Shift marked ${status}.`, "/hr/shifts");
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/shifts");
    }
    throw error;
  }
};

export default { index, schedule, newShift, create, edit, update, cancel, changeStatus };
