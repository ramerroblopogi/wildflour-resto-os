import { buildSort } from "../services/sorting.js";
import { Op } from "sequelize";
import { can } from "../middleware/auth.js";
import { Attendance, Shift, LeaveRequest, User } from "../models/index.js";
import {
  createEmployee,
  deactivateEmployee,
  getEmployeeDetail,
  listEmployees,
  orgOptions,
  updateEmployee,
  EMPLOYEE_STATUSES,
  PAY_TYPES,
} from "../services/employeeService.js";
import { hrDashboard, employeeHrHome } from "../services/hrDashboardService.js";
import {
  canViewSensitive,
  requireSelfEmployee,
} from "../services/hrScope.js";
import { optionalId, HrError } from "../services/hrValidation.js";
import { addDays, localDate } from "../services/hrTime.js";
import {
  done,
  formFailure,
  paginationLinks,
  plain,
} from "./hrHelpers.js";

function permissionFlags(user) {
  return {
    canCreate: can(user, "hr", "create"),
    canUpdate: can(user, "hr", "update"),
    canDelete: can(user, "hr", "delete"),
  };
}

export const dashboard = async (req, res) => {
  const data = await hrDashboard();
  return res.render("hr/dashboard", {
    title: "HR overview",
    ...data,
    ...permissionFlags(req.user),
  });
};

export const employeeIndex = async (req, res) => {
  const { q = "", departmentId = "", positionId = "", status = "", page = "1" } = req.query;

  const sortQuery = (() => {
    if (req.query.sortBy === "name_asc") return { ...req.query, sort: "name", dir: "asc" };
    if (req.query.sortBy === "name_desc") return { ...req.query, sort: "name", dir: "desc" };
    return req.query;
  })();

  const sort = buildSort({
    basePath: "/hr/employees",
    query: sortQuery,
    allowed: {
      employeeNo: { order: (dir) => [["employeeNo", dir.toUpperCase()]] },
      name: { order: (dir) => [["lastName", dir.toUpperCase()]] },
      department: { order: (dir) => [["department", "name", dir.toUpperCase()]] },
      position: { order: (dir) => [["position", "title", dir.toUpperCase()]] },
      status: { order: (dir) => [["status", dir.toUpperCase()]] },
      hireDate: { order: (dir) => [["hireDate", dir.toUpperCase()]] },
    },
    defaultKey: "name",
    defaultDir: "asc",
  });

  const [list, org] = await Promise.all([
    listEmployees({
      q,
      departmentId: optionalId(departmentId),
      positionId: optionalId(positionId),
      status,
      page,
      order: sort.order,
    }),
    orgOptions(),
  ]);

  return res.render("hr/employees/index", {
    title: "Employees",
    ...permissionFlags(req.user),
    employees: list.rows,
    total: list.total,
    pageCount: list.pageCount,
    pageSize: list.pageSize,
    sort,
    pagination: paginationLinks({
      basePath: "/hr/employees",
      query: req.query,
      page: list.page,
      pageCount: list.pageCount,
    }),
    filters: {
      q,
      departmentId: optionalId(departmentId) || "",
      positionId: optionalId(positionId) || "",
      status,
    },
    statuses: EMPLOYEE_STATUSES,
    departments: org.departments,
    positions: org.positions,
  });
};

async function employeeFormPayload(req, extra = {}) {
  const org = await orgOptions();
  const form = extra.form || {};
  const departmentValue = String(form.departmentId ?? "");
  const positionValue = String(form.positionId ?? "");
  return {
    departments: org.departments.map((department) => ({
      ...plain(department),
      selected: String(department.id) === departmentValue,
    })),
    positions: org.positions.map((position) => ({
      ...plain(position),
      selected: String(position.id) === positionValue,
    })),
    statuses: EMPLOYEE_STATUSES,
    payTypes: PAY_TYPES,
    ...permissionFlags(req.user),
    ...extra,
  };
}

export const employeeNew = async (req, res) => {
  const payload = await employeeFormPayload(req, {
    title: "New employee",
    mode: "create",
    form: {},
    errors: {},
    errorMessage: null,
  });
  return res.render("hr/employees/form", payload);
};

export const employeeCreate = async (req, res) => {
  try {
    const employee = await createEmployee({
      input: req.body,
      actorId: req.user.id,
      req,
    });
    return done(
      req,
      res,
      "success_msg",
      `Employee ${employee.employeeNo} created.`,
      `/hr/employees/${employee.id}`
    );
  } catch (error) {
    const failure = formFailure(error, { form: req.body });
    const payload = await employeeFormPayload(req, {
      title: "New employee",
      mode: "create",
      ...failure.view,
    });
    return res.status(failure.status).render("hr/employees/form", payload);
  }
};

export const employeeShow = async (req, res) => {
  const employeeId = optionalId(req.params.id);
  if (!employeeId) throw new HrError("Employee not found.", { status: 404 });

  const { employee, history } = await getEmployeeDetail(employeeId);
  const sensitive = canViewSensitive(req.user, employee);

  const [attendance, shifts, leave] = await Promise.all([
    Attendance.findAll({
      where: { employeeId },
      order: [
        ["workDate", "DESC"],
        ["id", "DESC"],
      ],
      limit: 8,
    }),
    Shift.findAll({
      where: { employeeId },
      order: [
        ["shiftDate", "DESC"],
        ["startTime", "ASC"],
      ],
      limit: 8,
    }),
    LeaveRequest.findAll({
      where: { employeeId },
      include: [{ model: User, as: "reviewer", attributes: ["id", "name"], required: false }],
      order: [
        ["startDate", "DESC"],
        ["id", "DESC"],
      ],
      limit: 8,
    }),
  ]);

  const linkedAccount = employee.account || null;

  return res.render("hr/employees/show", {
    title: employee.employeeNo,
    ...permissionFlags(req.user),
    employee: plain(employee),
    history,
    sensitive,
    attendance,
    shifts,
    leave,
    linkedAccount,
    linkedAccountActive: Boolean(linkedAccount && linkedAccount.isActive),
  });
};

export const employeeEdit = async (req, res) => {
  const employeeId = optionalId(req.params.id);
  if (!employeeId) throw new HrError("Employee not found.", { status: 404 });

  const { employee } = await getEmployeeDetail(employeeId);
  const payload = await employeeFormPayload(req, {
    title: `Edit ${employee.employeeNo}`,
    mode: "edit",
    form: plain(employee),
    errors: {},
    errorMessage: null,
  });
  return res.render("hr/employees/form", payload);
};

export const employeeUpdate = async (req, res) => {
  const employeeId = optionalId(req.params.id);
  if (!employeeId) throw new HrError("Employee not found.", { status: 404 });

  try {
    await updateEmployee({
      id: employeeId,
      input: req.body,
      actorId: req.user.id,
      req,
    });
    return done(req, res, "success_msg", "Employee record updated.", `/hr/employees/${employeeId}`);
  } catch (error) {
    const failure = formFailure(error, { form: req.body });
    const payload = await employeeFormPayload(req, {
      title: "Edit employee",
      mode: "edit",
      ...failure.view,
      form: { ...req.body, id: employeeId },
    });
    return res.status(failure.status).render("hr/employees/form", payload);
  }
};

export const employeeDeactivate = async (req, res) => {
  const employeeId = optionalId(req.params.id);
  if (!employeeId) throw new HrError("Employee not found.", { status: 404 });

  try {
    await deactivateEmployee({
      id: employeeId,
      reason: req.body.reason,
      effectiveDate: req.body.effectiveDate,
      actorId: req.user.id,
      req,
    });
    return done(req, res, "success_msg", "Employee deactivated.", `/hr/employees/${employeeId}`);
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, `/hr/employees/${employeeId}`);
    }
    throw error;
  }
};

export const me = async (req, res) => {
  let employee;
  try {
    employee = requireSelfEmployee(req.user);
  } catch (error) {
    if (error instanceof HrError) {
      res.status(error.status).render("errors/403", {
        title: "No employee record",
        currentUser: req.user,
        message: error.message,
      });
      return;
    }
    throw error;
  }

  const data = await employeeHrHome(employee);
  return res.render("hr/me", {
    title: "My HR",
    ...data,
    employee: plain(employee),
    canManage: can(req.user, "hr", "update"),
  });
};

export const myAttendanceHistory = async (req, res) => {
  const employee = requireSelfEmployee(req.user);
  const records = await Attendance.findAll({
    where: { employeeId: employee.id },
    order: [
      ["workDate", "DESC"],
      ["id", "DESC"],
    ],
    limit: 90,
  });
  return res.render("hr/attendance/mine", {
    title: "My attendance",
    employee,
    records,
    canManage: can(req.user, "hr", "update"),
  });
};

export const myShiftHistory = async (req, res) => {
  const employee = requireSelfEmployee(req.user);
  const shifts = await Shift.findAll({
    where: { employeeId: employee.id, shiftDate: { [Op.gte]: addDays(localDate(), -14) } },
    order: [
      ["shiftDate", "DESC"],
      ["startTime", "ASC"],
    ],
    limit: 60,
  });
  return res.render("hr/shifts/mine", {
    title: "My schedule",
    employee,
    shifts,
    canManage: can(req.user, "hr", "update"),
  });
};

export default {
  dashboard,
  employeeIndex,
  employeeNew,
  employeeCreate,
  employeeShow,
  employeeEdit,
  employeeUpdate,
  employeeDeactivate,
  me,
  myAttendanceHistory,
  myShiftHistory,
};
