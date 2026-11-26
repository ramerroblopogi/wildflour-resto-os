import { can } from "../middleware/auth.js";
import {
  cancelLeave,
  decideLeave,
  getLeaveRequest,
  leaveBalances,
  listLeaveRequests,
  listLeaveTypes,
  requestLeave,
  saveLeaveType,
  LEAVE_STATUSES,
  LEAVE_TYPES,
} from "../services/leaveService.js";
import { activeEmployeeOptions } from "../services/employeeService.js";
import { selfEmployee } from "../services/hrScope.js";
import { localDate, leaveYear } from "../services/hrTime.js";
import { HrError, optionalId } from "../services/hrValidation.js";
import { done, formFailure, paginationLinks, plain } from "./hrHelpers.js";

function isOwner(user, record) {
  const employee = selfEmployee(user);
  return Boolean(employee && Number(employee.id) === Number(record.employeeId));
}

async function requestFormPayload(req, extra = {}) {
  const [typeRows, employeeRows, balances] = await Promise.all([
    listLeaveTypes({ includeInactive: false }),
    can(req.user, "hr", "create") ? activeEmployeeOptions() : [],
    selfEmployee(req.user)
      ? leaveBalances(selfEmployee(req.user).id, leaveYear(localDate()))
      : [],
  ]);
  const form = extra.form || {};
  const types = typeRows.map((type) => ({
    ...plain(type),
    selected: type.code === String(form.leaveType ?? ""),
  }));
  const employees = employeeRows.map((employee) => ({
    ...plain(employee),
    selected: String(employee.id) === String(form.employeeId ?? ""),
  }));
  return {
    types,
    employees,
    balances,
    canCreateForOthers: can(req.user, "hr", "create"),
    ...extra,
  };
}

export const index = async (req, res) => {
  const status = req.query.status || "";
  const from = req.query.from || "";
  const to = req.query.to || "";

  const [list, pending] = await Promise.all([
    listLeaveRequests({
      status,
      from: from || null,
      to: to || null,
      page: req.query.page || 1,
      pageSize: 20,
    }),
    listLeaveRequests({ status: "pending", pageSize: 100 }),
  ]);

  return res.render("hr/leave/index", {
    title: "Leave requests",
    canUpdate: can(req.user, "hr", "update"),
    canCreate: can(req.user, "hr", "create"),
    rows: list.rows,
    total: list.total,
    pendingCount: pending.total,
    statuses: LEAVE_STATUSES,
    filters: { status, from, to },
    pagination: paginationLinks({
      basePath: "/hr/leave",
      query: req.query,
      page: list.page,
      pageCount: list.pageCount,
    }),
  });
};

export const newRequest = async (req, res) => {
  const payload = await requestFormPayload(req, {
    title: "File leave",
    mode: "create",
    form: { leaveType: "vacation", employeeId: req.query.employeeId || "" },
    errors: {},
    errorMessage: null,
  });
  return res.render("hr/leave/form", payload);
};

export const create = async (req, res) => {
  const owner = selfEmployee(req.user);
  const requestedEmployeeId = optionalId(req.body.employeeId);

  if (!owner && !can(req.user, "hr", "create")) {
    return done(
      req,
      res,
      "error_msg",
      "Your account is not linked to an employee record. Ask HR to link it.",
      "/dashboard"
    );
  }

  if (
    requestedEmployeeId &&
    owner &&
    requestedEmployeeId !== owner.id &&
    !can(req.user, "hr", "create")
  ) {
    return res.status(403).render("errors/403", {
      title: "Access denied",
      currentUser: req.user,
      message: "You may only file leave for yourself.",
    });
  }

  const employeeId =
    can(req.user, "hr", "create") && requestedEmployeeId ? requestedEmployeeId : owner?.id;

  try {
    const record = await requestLeave({
      employeeId,
      input: req.body,
      actorId: req.user.id,
      req,
    });
    return done(
      req,
      res,
      "success_msg",
      record.status === "approved"
        ? "Leave request created and auto-approved by policy."
        : "Leave request submitted for review.",
      `/hr/leave/${record.id}`
    );
  } catch (error) {
    const failure = formFailure(error, { form: req.body });
    const payload = await requestFormPayload(req, {
      title: "File leave",
      mode: "create",
      ...failure.view,
    });
    return res.status(failure.status).render("hr/leave/form", payload);
  }
};

export const show = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Leave request not found.", { status: 404 });

  const record = await getLeaveRequest(id);
  if (!isOwner(req.user, record) && !can(req.user, "hr", "view")) {
    return res.status(403).render("errors/403", {
      title: "Access denied",
      currentUser: req.user,
      message: "You may only view your own leave requests.",
    });
  }

  return res.render("hr/leave/show", {
    title: `Leave request #${record.id}`,
    canUpdate: can(req.user, "hr", "update"),
    canManage: can(req.user, "hr", "update"),
    owner: isOwner(req.user, record),
    record,
    plainRecord: plain(record),
  });
};

export const decision = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Leave request not found.", { status: 404 });

  try {
    const record = await decideLeave({
      id,
      decision: String(req.body.decision || ""),
      notes: req.body.notes,
      actorUser: req.user,
      req,
    });
    return done(
      req,
      res,
      "success_msg",
      `Leave request ${record.status}.`,
      `/hr/leave/${record.id}`
    );
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, `/hr/leave/${id}`);
    }
    throw error;
  }
};

export const cancel = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Leave request not found.", { status: 404 });

  try {
    await cancelLeave({
      id,
      reason: req.body.reason,
      actorUser: req.user,
      canManage: can(req.user, "hr", "update"),
      req,
    });
    return done(req, res, "success_msg", "Leave request cancelled.", `/hr/leave/${id}`);
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, `/hr/leave/${id}`);
    }
    throw error;
  }
};

export const types = async (req, res) => {
  const rows = await listLeaveTypes({ includeInactive: true });
  return res.render("hr/leave/types", {
    title: "Leave types",
    canCreate: can(req.user, "hr", "create"),
    canUpdate: can(req.user, "hr", "update"),
    types: rows,
    codes: LEAVE_TYPES,
    errors: {},
    errorMessage: null,
  });
};

export const createType = async (req, res) => {
  try {
    const record = await saveLeaveType({ input: req.body, actorId: req.user.id, req });
    return done(req, res, "success_msg", `Leave type ${record.name} created.`, "/hr/leave/types");
  } catch (error) {
    const failure = formFailure(error, { form: req.body });
    const rows = await listLeaveTypes({ includeInactive: true });
    return res.status(failure.status).render("hr/leave/types", {
      title: "Leave types",
      canCreate: can(req.user, "hr", "create"),
      canUpdate: can(req.user, "hr", "update"),
      types: rows,
      codes: LEAVE_TYPES,
      ...failure.view,
    });
  }
};

export const updateType = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Leave type not found.", { status: 404 });

  try {
    await saveLeaveType({ id, input: req.body, actorId: req.user.id, req });
    return done(req, res, "success_msg", "Leave type updated.", "/hr/leave/types");
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/leave/types");
    }
    throw error;
  }
};

export const deactivateType = async (req, res) => {
  const id = optionalId(req.params.id);
  if (!id) throw new HrError("Leave type not found.", { status: 404 });

  const rows = await listLeaveTypes({ includeInactive: true });
  const target = rows.find((row) => row.id === id);
  if (!target) throw new HrError("Leave type not found.", { status: 404 });

  try {
    await saveLeaveType({
      id,
      input: {
        code: target.code,
        name: target.name,
        description: target.description,
        isPaid: target.isPaid ? "1" : "0",
        annualAllowanceDays:
          target.annualAllowanceDays === null ? "" : target.annualAllowanceDays,
        maxDaysPerRequest:
          target.maxDaysPerRequest === null ? "" : target.maxDaysPerRequest,
        requiresApproval: target.requiresApproval ? "1" : "0",
        isActive: "0",
      },
      actorId: req.user.id,
      req,
    });
    return done(req, res, "success_msg", "Leave type deactivated.", "/hr/leave/types");
  } catch (error) {
    if (error instanceof HrError) {
      return done(req, res, "error_msg", error.message, "/hr/leave/types");
    }
    throw error;
  }
};

export default {
  index,
  newRequest,
  create,
  show,
  decision,
  cancel,
  types,
  createType,
  updateType,
  deactivateType,
};
