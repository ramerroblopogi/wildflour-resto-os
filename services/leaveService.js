import { Op } from "sequelize";
import {
  sequelize,
  LeaveType,
  LeaveRequest,
  Employee,
  User,
  Department,
} from "../models/index.js";
import { recordAudit } from "./auditService.js";
import { localDate, inclusiveDays, leaveYear } from "./hrTime.js";
import {
  fail,
  HrError,
  trimOrNull,
  trimString,
  optionalId,
  optionalNumber,
  isDateOnly,
} from "./hrValidation.js";

export const LEAVE_TYPES = ["vacation", "sick", "emergency", "unpaid", "other"];
export const LEAVE_STATUSES = ["pending", "approved", "rejected", "cancelled"];
const OPEN_STATUSES = ["pending", "approved"];
export const LEAVE_PAGE_SIZE = 20;

function parseFlag(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "on", "yes"].includes(String(value).toLowerCase());
}

function validationError(errors) {
  return new HrError("Please correct the highlighted fields.", {
    status: 422,
    code: "HR_VALIDATION",
    errors,
  });
}

/* ── Leave types ─────────────────────────────────────────────────────────── */

export async function listLeaveTypes({ includeInactive = true } = {}) {
  const where = includeInactive ? {} : { isActive: true };
  return LeaveType.findAll({
    where,
    order: [
      ["name", "ASC"],
      ["id", "ASC"],
    ],
  });
}

export function normalizeLeaveTypeInput(input = {}) {
  const errors = {};
  const code = trimString(input.code).toLowerCase();
  const values = {
    code,
    name: trimString(input.name),
    description: trimOrNull(input.description),
    isPaid: parseFlag(input.isPaid, false),
    annualAllowanceDays: optionalNumber(input.annualAllowanceDays, { min: 0, max: 366 }),
    maxDaysPerRequest: optionalNumber(input.maxDaysPerRequest, { min: 0.5, max: 366 }),
    requiresApproval: parseFlag(input.requiresApproval, true),
    isActive: parseFlag(input.isActive, true),
  };

  if (!values.name) errors.name = "Leave type name is required.";
  else if (values.name.length > 80) errors.name = "Name must be 80 characters or fewer.";
  if (!code) {
    values.code = values.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 30);
  }
  if (!values.code || !/^[a-z0-9_]{2,30}$/.test(values.code)) {
    errors.code = "Code must be 2–30 lowercase letters, digits or underscores.";
  }
  if (!LEAVE_TYPES.includes(values.code) && !/^[a-z0-9_]+$/.test(values.code)) {
    errors.code = "Code uses unsupported characters.";
  }
  if (values.description && values.description.length > 255) {
    errors.description = "Description must be 255 characters or fewer.";
  }
  if (
    input.annualAllowanceDays !== undefined &&
    String(input.annualAllowanceDays).trim() !== "" &&
    values.annualAllowanceDays === null
  ) {
    errors.annualAllowanceDays = "Annual allowance must be between 0 and 366 days.";
  }
  if (
    input.maxDaysPerRequest !== undefined &&
    String(input.maxDaysPerRequest).trim() !== "" &&
    values.maxDaysPerRequest === null
  ) {
    errors.maxDaysPerRequest = "Maximum days per request must be between 0.5 and 366.";
  }
  if (
    values.annualAllowanceDays !== null &&
    values.maxDaysPerRequest !== null &&
    values.maxDaysPerRequest > values.annualAllowanceDays &&
    values.annualAllowanceDays > 0
  ) {
    errors.maxDaysPerRequest =
      "Maximum days per request cannot exceed the annual allowance.";
  }

  return { errors, values, hasErrors: Object.keys(errors).length > 0 };
}

export async function saveLeaveType({ id = null, input = {}, actorId = null, req = null } = {}) {
  const { errors, values } = normalizeLeaveTypeInput(input);
  if (Object.keys(errors).length) throw validationError(errors);

  const existingByCode = await LeaveType.findOne({ where: { code: values.code } });
  if (existingByCode && existingByCode.id !== Number(id)) {
    throw validationError({ code: "Another leave type already uses that code." });
  }

  const payload = {
    ...values,
    annualAllowanceDays: values.annualAllowanceDays,
    maxDaysPerRequest: values.maxDaysPerRequest,
  };

  let record;
  if (id) {
    record = await LeaveType.findByPk(id);
    if (!record) fail("Leave type not found.", 404, "HR_NOT_FOUND");
    await record.update(payload);
  } else {
    record = await LeaveType.create(payload);
  }

  await recordAudit({
    userId: actorId,
    action: id ? "leave_type.update" : "leave_type.create",
    module: "hr",
    entityType: "leave_type",
    entityId: record.id,
    description: `${id ? "Updated" : "Created"} leave type ${record.code}`,
    metadata: {
      code: record.code,
      annualAllowanceDays: record.annualAllowanceDays,
      maxDaysPerRequest: record.maxDaysPerRequest,
      requiresApproval: record.requiresApproval,
      isActive: record.isActive,
    },
    req,
  });

  return record;
}

/* ── Balances ────────────────────────────────────────────────────────────── */

/**
 * Approved/pending days per leave type for one calendar year.
 *
 * The leave year is the calendar year of `start_date`; a request that spans a
 * year boundary is counted in full against its start year. No holiday calendar
 * exists in this installation, so a day is one calendar day.
 */
export async function leaveUsage(employeeId, year, { excludeId = null } = {}) {
  const where = {
    employeeId,
    status: { [Op.in]: OPEN_STATUSES },
    startDate: { [Op.between]: [`${year}-01-01`, `${year}-12-31`] },
  };
  if (excludeId) where.id = { [Op.ne]: excludeId };

  const rows = await LeaveRequest.findAll({
    where,
    attributes: ["leaveType", "status", "daysCount"],
  });

  const usage = new Map();
  for (const row of rows) {
    const entry = usage.get(row.leaveType) || { approved: 0, pending: 0 };
    const days = Number(row.daysCount || 0);
    if (row.status === "approved") entry.approved += days;
    else entry.pending += days;
    usage.set(row.leaveType, entry);
  }
  return usage;
}

export async function leaveBalances(employeeId, year = leaveYear(localDate())) {
  const [types, usage] = await Promise.all([
    LeaveType.findAll({ where: { isActive: true }, order: [["name", "ASC"]] }),
    leaveUsage(employeeId, year),
  ]);

  return types.map((type) => {
    const entry = usage.get(type.code) || { approved: 0, pending: 0 };
    const allowance =
      type.annualAllowanceDays === null ? null : Number(type.annualAllowanceDays);
    return {
      code: type.code,
      name: type.name,
      isPaid: type.isPaid,
      allowance,
      approvedDays: entry.approved,
      pendingDays: entry.pending,
      remaining: allowance === null ? null : Math.max(0, allowance - entry.approved - entry.pending),
      enforced: allowance !== null,
    };
  });
}

/* ── Requests ────────────────────────────────────────────────────────────── */

export function normalizeLeaveRequestInput(input = {}) {
  const errors = {};
  const values = {
    employeeId: optionalId(input.employeeId),
    leaveType: trimString(input.leaveType),
    startDate: trimOrNull(input.startDate),
    endDate: trimOrNull(input.endDate),
    reason: trimOrNull(input.reason),
  };

  if (!values.leaveType) errors.leaveType = "Select a leave type.";
  if (!values.startDate || !isDateOnly(values.startDate)) {
    errors.startDate = "Enter a valid start date.";
  }
  if (!values.endDate || !isDateOnly(values.endDate)) {
    errors.endDate = "Enter a valid end date.";
  }
  if (
    values.startDate &&
    values.endDate &&
    isDateOnly(values.startDate) &&
    isDateOnly(values.endDate) &&
    values.endDate < values.startDate
  ) {
    errors.endDate = "End date cannot be before the start date.";
  }
  if (values.reason && values.reason.length > 500) {
    errors.reason = "Reason must be 500 characters or fewer.";
  }
  if (values.startDate && isDateOnly(values.startDate)) {
    values.daysCount = inclusiveDays(values.startDate, values.endDate);
  }

  return { errors, values, hasErrors: Object.keys(errors).length > 0 };
}

export async function requestLeave({
  employeeId,
  input = {},
  actorId = null,
  req = null,
} = {}) {
  const { errors, values } = normalizeLeaveRequestInput({ ...input, employeeId });
  if (Object.keys(errors).length) throw validationError(errors);

  const type = await LeaveType.findOne({ where: { code: values.leaveType } });
  if (!type) {
    throw validationError({
      leaveType: `Unknown leave type. Configured types: ${
        (await listLeaveTypes({ includeInactive: false })).map((row) => row.code).join(", ") ||
        "none"
      }.`,
    });
  }
  if (!type.isActive) {
    throw validationError({ leaveType: "That leave type is no longer available." });
  }

  if (
    type.maxDaysPerRequest !== null &&
    values.daysCount > Number(type.maxDaysPerRequest)
  ) {
    throw validationError({
      endDate: `This leave type allows at most ${Number(
        type.maxDaysPerRequest
      )} day(s) per request.`,
    });
  }

  const year = leaveYear(values.startDate);
  const allowance =
    type.annualAllowanceDays === null ? null : Number(type.annualAllowanceDays);

  return sequelize.transaction(async (transaction) => {
    // Serialise all leave writes for one employee on a stable row.
    const employee = await Employee.findByPk(values.employeeId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!employee) {
      throw validationError({ employeeId: "That employee no longer exists." });
    }
    if (employee.status === "inactive") {
      fail("An inactive employee cannot file leave.", 409, "HR_EMPLOYEE_INACTIVE");
    }

    const overlapping = await LeaveRequest.findAll({
      where: {
        employeeId: employee.id,
        status: { [Op.in]: OPEN_STATUSES },
        startDate: { [Op.lte]: values.endDate },
        endDate: { [Op.gte]: values.startDate },
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (overlapping.length) {
      const existing = overlapping[0];
      fail(
        `You already have a ${existing.status} leave request covering ${String(
          existing.startDate
        )}–${String(existing.endDate)}.`,
        409,
        "HR_LEAVE_OVERLAP"
      );
    }

    if (allowance !== null) {
      const usage = await leaveUsage(employee.id, year);
      const entry = usage.get(type.code) || { approved: 0, pending: 0 };
      const committed = entry.approved + entry.pending;
      if (committed + values.daysCount > allowance) {
        fail(
          `This request needs ${values.daysCount} day(s) but only ${Math.max(
            0,
            allowance - committed
          )} of the ${allowance}-day ${type.name.toLowerCase()} allowance remain.`,
          409,
          "HR_LEAVE_BALANCE_EXCEEDED"
        );
      }
    }

    const autoApprove = !type.requiresApproval;
    const record = await LeaveRequest.create(
      {
        employeeId: employee.id,
        leaveType: type.code,
        startDate: values.startDate,
        endDate: values.endDate,
        daysCount: values.daysCount,
        reason: values.reason,
        status: autoApprove ? "approved" : "pending",
        reviewedBy: null,
        reviewedAt: autoApprove ? new Date() : null,
        reviewNotes: autoApprove ? "Auto-approved: this leave type needs no review" : null,
      },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: autoApprove ? "leave.auto_approve" : "leave.request",
      module: "hr",
      entityType: "leave_request",
      entityId: record.id,
      description: `${employee.employeeNo} filed ${type.name} for ${values.startDate}–${values.endDate} (${values.daysCount} day(s))`,
      metadata: {
        employeeId: employee.id,
        leaveType: type.code,
        startDate: values.startDate,
        endDate: values.endDate,
        daysCount: values.daysCount,
        status: record.status,
      },
      req,
      transaction,
    });

    return record;
  });
}

const ALLOWED_DECISIONS = { approve: "approved", reject: "rejected" };

export async function decideLeave({
  id,
  decision,
  notes = null,
  actorUser = null,
  req = null,
} = {}) {
  const targetStatus = ALLOWED_DECISIONS[decision];
  if (!targetStatus) fail("Decision must be approve or reject.", 400, "HR_INVALID_DECISION");

  return sequelize.transaction(async (transaction) => {
    const record = await LeaveRequest.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!record) fail("Leave request not found.", 404, "HR_NOT_FOUND");

    if (record.status !== "pending") {
      fail(
        `This request is already ${record.status} and cannot be ${targetStatus}.`,
        409,
        "HR_LEAVE_INVALID_TRANSITION"
      );
    }

    const actorEmployeeId = actorUser?.employeeId ?? actorUser?.employee?.id ?? null;
    if (actorEmployeeId && Number(actorEmployeeId) === Number(record.employeeId)) {
      fail(
        "You cannot review your own leave request. Ask another authorized reviewer.",
        403,
        "HR_LEAVE_SELF_REVIEW"
      );
    }

    if (targetStatus === "approved") {
      const type = await LeaveType.findOne({
        where: { code: record.leaveType },
        transaction,
      });
      const allowance =
        type && type.annualAllowanceDays !== null
          ? Number(type.annualAllowanceDays)
          : null;
      if (allowance !== null) {
        const usage = await leaveUsage(record.employeeId, leaveYear(record.startDate), {
          excludeId: record.id,
        });
        const entry = usage.get(record.leaveType) || { approved: 0, pending: 0 };
        if (entry.approved + Number(record.daysCount || 0) > allowance) {
          fail(
            `Approving this request would exceed the ${allowance}-day allowance for ${record.leaveType}.`,
            409,
            "HR_LEAVE_BALANCE_EXCEEDED"
          );
        }
      }
    }

    await record.update(
      {
        status: targetStatus,
        reviewedBy: actorUser?.id ?? null,
        reviewedAt: new Date(),
        reviewNotes: trimOrNull(notes),
      },
      { transaction }
    );

    await recordAudit({
      userId: actorUser?.id ?? null,
      action: targetStatus === "approved" ? "leave.approve" : "leave.reject",
      module: "hr",
      entityType: "leave_request",
      entityId: record.id,
      description: `Leave request ${record.id} ${targetStatus} (${record.leaveType}, ${String(
        record.startDate
      )}–${String(record.endDate)})`,
      metadata: {
        employeeId: record.employeeId,
        leaveType: record.leaveType,
        daysCount: Number(record.daysCount || 0),
        status: targetStatus,
        notes: trimOrNull(notes),
      },
      req,
      transaction,
    });

    return record;
  });
}

export async function cancelLeave({
  id,
  reason = null,
  actorUser = null,
  canManage = false,
  req = null,
} = {}) {
  return sequelize.transaction(async (transaction) => {
    const record = await LeaveRequest.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!record) fail("Leave request not found.", 404, "HR_NOT_FOUND");

    const actorEmployeeId = actorUser?.employeeId ?? actorUser?.employee?.id ?? null;
    const isOwner = actorEmployeeId && Number(actorEmployeeId) === Number(record.employeeId);
    if (!isOwner && !canManage) {
      fail("You may only cancel your own leave requests.", 403, "HR_FORBIDDEN_SCOPE");
    }

    if (["rejected", "cancelled"].includes(record.status)) {
      fail(
        `This request is already ${record.status} and cannot be cancelled.`,
        409,
        "HR_LEAVE_INVALID_TRANSITION"
      );
    }
    if (String(record.endDate) < localDate()) {
      fail(
        "A leave request that already ended cannot be cancelled.",
        409,
        "HR_LEAVE_ALREADY_ENDED"
      );
    }

    const previousStatus = record.status;
    await record.update({ status: "cancelled" }, { transaction });

    await recordAudit({
      userId: actorUser?.id ?? null,
      action: "leave.cancel",
      module: "hr",
      entityType: "leave_request",
      entityId: record.id,
      description: `Leave request ${record.id} cancelled (was ${previousStatus})`,
      metadata: {
        employeeId: record.employeeId,
        previousStatus,
        reason: trimOrNull(reason),
        cancelledByEmployee: Boolean(isOwner),
      },
      req,
      transaction,
    });

    return record;
  });
}

export async function listLeaveRequests({
  employeeId = null,
  status = "",
  from = null,
  to = null,
  page = 1,
  pageSize = LEAVE_PAGE_SIZE,
} = {}) {
  const where = {};
  if (employeeId) where.employeeId = employeeId;
  if (status && LEAVE_STATUSES.includes(status)) where.status = status;
  if (from) where.endDate = { ...(where.endDate || {}), [Op.gte]: from };
  if (to) where.startDate = { ...(where.startDate || {}), [Op.lte]: to };

  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const size = Math.min(100, Math.max(5, Number.parseInt(pageSize, 10) || LEAVE_PAGE_SIZE));

  const { rows, count } = await LeaveRequest.findAndCountAll({
    where,
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
        include: [{ model: Department, as: "department", attributes: ["id", "name"] }],
      },
      { model: User, as: "reviewer", attributes: ["id", "name"], required: false },
    ],
    order: [
      ["startDate", "DESC"],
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

export async function getLeaveRequest(id) {
  const record = await LeaveRequest.findByPk(id, {
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName", "status"],
        include: [{ model: Department, as: "department", attributes: ["id", "name"] }],
      },
      { model: User, as: "reviewer", attributes: ["id", "name"], required: false },
    ],
  });
  if (!record) fail("Leave request not found.", 404, "HR_NOT_FOUND");
  return record;
}

export async function pendingLeaveRequests({ limit = 8 } = {}) {
  return LeaveRequest.findAll({
    where: { status: "pending" },
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
      },
    ],
    order: [["id", "ASC"]],
    limit,
  });
}

export async function pendingLeaveCount() {
  return LeaveRequest.count({ where: { status: "pending" } });
}

export default {
  listLeaveTypes,
  saveLeaveType,
  normalizeLeaveTypeInput,
  leaveUsage,
  leaveBalances,
  requestLeave,
  decideLeave,
  cancelLeave,
  listLeaveRequests,
  getLeaveRequest,
  pendingLeaveRequests,
  pendingLeaveCount,
  LEAVE_TYPES,
  LEAVE_STATUSES,
};
