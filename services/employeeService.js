import { Op, QueryTypes } from "sequelize";
import {
  sequelize,
  Employee,
  User,
  Department,
  Position,
  EmployeeStatusHistory,
} from "../models/index.js";
import { recordAudit } from "./auditService.js";
import { localDate } from "./hrTime.js";
import {
  HrError,
  fail,
  isEmail,
  isDateOnly,
  trimOrNull,
  trimString,
  optionalId,
  optionalNumber,
} from "./hrValidation.js";

export const EMPLOYEE_STATUSES = ["active", "inactive", "on_leave"];
export const PAY_TYPES = ["hourly", "daily", "monthly"];
const EMPLOYEE_NO_PATTERN = /^[A-Za-z0-9-]{3,30}$/;
export const EMPLOYEE_PAGE_SIZE = 20;

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

export function normalizeEmployeeInput(input = {}) {
  const errors = {};
  const values = {
    employeeNo: trimOrNull(input.employeeNo),
    firstName: trimString(input.firstName),
    lastName: trimString(input.lastName),
    email: trimOrNull(input.email),
    phone: trimOrNull(input.phone),
    address: trimOrNull(input.address),
    emergencyContact: trimOrNull(input.emergencyContact),
    departmentId: optionalId(input.departmentId),
    positionId: optionalId(input.positionId),
    hireDate: trimOrNull(input.hireDate),
    status: trimString(input.status, "active") || "active",
    baseRate: optionalNumber(input.baseRate, { min: 0, max: 9999999.99 }),
    payType: trimString(input.payType, "hourly") || "hourly",
    notes: trimOrNull(input.notes),
    separationDate: trimOrNull(input.separationDate),
    separationReason: trimOrNull(input.separationReason),
  };

  if (!values.firstName) errors.firstName = "First name is required.";
  else if (values.firstName.length > 80) errors.firstName = "First name must be 80 characters or fewer.";

  if (!values.lastName) errors.lastName = "Last name is required.";
  else if (values.lastName.length > 80) errors.lastName = "Last name must be 80 characters or fewer.";

  if (values.employeeNo && !EMPLOYEE_NO_PATTERN.test(values.employeeNo)) {
    errors.employeeNo = "Employee ID must be 3–30 letters, digits or dashes.";
  }
  if (values.email && !isEmail(values.email)) {
    errors.email = "Enter a valid email address.";
  }
  if (values.phone && values.phone.length > 40) {
    errors.phone = "Contact number must be 40 characters or fewer.";
  }
  if (values.address && values.address.length > 255) {
    errors.address = "Address must be 255 characters or fewer.";
  }
  if (values.emergencyContact && values.emergencyContact.length > 160) {
    errors.emergencyContact = "Emergency contact must be 160 characters or fewer.";
  }
  if (!isBlank(input.departmentId) && values.departmentId === null) {
    errors.departmentId = "Select a valid department.";
  }
  if (!isBlank(input.positionId) && values.positionId === null) {
    errors.positionId = "Select a valid position.";
  }
  if (values.hireDate && !isDateOnly(values.hireDate)) {
    errors.hireDate = "Enter a valid hire date.";
  }
  if (values.separationDate && !isDateOnly(values.separationDate)) {
    errors.separationDate = "Enter a valid separation date.";
  }
  if (!isBlank(input.baseRate) && values.baseRate === null) {
    errors.baseRate = "Base rate must be a number between 0 and 9,999,999.99.";
  }
  if (!EMPLOYEE_STATUSES.includes(values.status)) {
    errors.status = `Status must be one of: ${EMPLOYEE_STATUSES.join(", ")}.`;
  }
  if (!PAY_TYPES.includes(values.payType)) {
    errors.payType = `Pay type must be one of: ${PAY_TYPES.join(", ")}.`;
  }
  if (values.notes && values.notes.length > 2000) {
    errors.notes = "Notes must be 2,000 characters or fewer.";
  }

  return { errors, values, hasErrors: Object.keys(errors).length > 0 };
}

export function validationError(errors) {
  return new HrError("Please correct the highlighted fields.", {
    status: 422,
    code: "HR_VALIDATION",
    errors,
  });
}

async function resolveOrgAssignment(values, transaction) {
  let departmentId = values.departmentId;
  let positionId = values.positionId;

  if (positionId) {
    const position = await Position.findByPk(positionId, { transaction });
    if (!position) {
      throw validationError({ positionId: "That position no longer exists." });
    }
    if (departmentId && position.departmentId !== departmentId) {
      throw validationError({
        positionId: "That position belongs to a different department.",
      });
    }
    departmentId = position.departmentId;
  }

  if (departmentId) {
    const department = await Department.findByPk(departmentId, { transaction });
    if (!department) {
      throw validationError({ departmentId: "That department no longer exists." });
    }
  }

  return { departmentId, positionId };
}

async function generateEmployeeNo(transaction) {
  const rows = await sequelize.query(
    "SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM `employees`",
    { type: QueryTypes.SELECT, transaction }
  );
  const next = Number(rows[0]?.nextId || 1);
  return `WFC-${String(next).padStart(4, "0")}`;
}

async function assertEmployeeNoAvailable(employeeNo, transaction, excludeId = null) {
  const where = { employeeNo };
  if (excludeId) where.id = { [Op.ne]: excludeId };
  const existing = await Employee.findOne({ where, transaction });
  if (existing) {
    throw validationError({ employeeNo: "That employee ID is already in use." });
  }
}

function uniqueError(error) {
  if (error?.name === "SequelizeUniqueConstraintError") {
    return new HrError("That employee ID is already in use.", {
      status: 422,
      code: "HR_DUPLICATE_EMPLOYEE_NO",
      errors: { employeeNo: "That employee ID is already in use." },
    });
  }
  return error;
}

async function createStatusHistory(employee, { fromStatus, reason, actorId, transaction }) {
  await EmployeeStatusHistory.create(
    {
      employeeId: employee.id,
      fromStatus,
      toStatus: employee.status,
      reason,
      changedBy: actorId,
      effectiveDate: employee.separationDate || localDate(),
    },
    { transaction }
  );
}

export async function createEmployee({ input = {}, actorId = null, req = null } = {}) {
  const { errors, values } = normalizeEmployeeInput(input);
  if (Object.keys(errors).length) throw validationError(errors);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await sequelize.transaction(async (transaction) => {
        const org = await resolveOrgAssignment(values, transaction);
        const employeeNo = values.employeeNo || (await generateEmployeeNo(transaction));
        await assertEmployeeNoAvailable(employeeNo, transaction);

        const payload = {
          ...values,
          ...org,
          employeeNo,
          departmentId: org.departmentId,
          positionId: org.positionId,
          isSampleData: false,
        };
        if (payload.status === "inactive" && !payload.separationDate) {
          payload.separationDate = localDate();
        }

        const employee = await Employee.create(payload, { transaction });

        if (employee.status !== "active" || employee.separationDate) {
          await createStatusHistory(employee, {
            fromStatus: null,
            reason: "Initial employment status",
            actorId,
            transaction,
          });
        }

        await recordAudit({
          userId: actorId,
          action: "employee.create",
          module: "hr",
          entityType: "employee",
          entityId: employee.id,
          description: `Created employee ${employee.employeeNo} (${employee.firstName} ${employee.lastName})`,
          metadata: {
            status: employee.status,
            departmentId: employee.departmentId,
            positionId: employee.positionId,
          },
          req,
          transaction,
        });

        return employee;
      });
    } catch (error) {
      if (
        !values.employeeNo &&
        error?.name === "SequelizeUniqueConstraintError" &&
        attempt < 2
      ) {
        continue;
      }
      throw uniqueError(error);
    }
  }

  return fail("Could not allocate a unique employee ID. Please try again.", 409, "HR_EMPLOYEE_NO");
}

export async function updateEmployee({ id, input = {}, actorId = null, req = null } = {}) {
  const { errors, values } = normalizeEmployeeInput(input);
  if (Object.keys(errors).length) throw validationError(errors);

  return sequelize.transaction(async (transaction) => {
    const employee = await Employee.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!employee) fail("Employee not found.", 404, "HR_NOT_FOUND");

    const employeeNo = values.employeeNo || employee.employeeNo;
    await assertEmployeeNoAvailable(employeeNo, transaction, employee.id);

    const org = await resolveOrgAssignment(values, transaction);
    const previousStatus = employee.status;

    const payload = {
      ...values,
      ...org,
      employeeNo,
      departmentId: org.departmentId,
      positionId: org.positionId,
    };

    if (values.status === "active") {
      payload.separationDate = null;
      payload.separationReason = null;
    } else if (values.status === "inactive" && !payload.separationDate) {
      payload.separationDate = localDate();
    }

    await employee.update(payload, { transaction });

    if (previousStatus !== employee.status) {
      await createStatusHistory(employee, {
        fromStatus: previousStatus,
        reason: trimOrNull(input.statusReason) || "Status changed in employee record",
        actorId,
        transaction,
      });
    }

    await recordAudit({
      userId: actorId,
      action: "employee.update",
      module: "hr",
      entityType: "employee",
      entityId: employee.id,
      description: `Updated employee ${employee.employeeNo}`,
      metadata: {
        previousStatus,
        status: employee.status,
        departmentId: employee.departmentId,
        positionId: employee.positionId,
        employeeNo,
      },
      req,
      transaction,
    });

    return employee;
  });
}

export async function deactivateEmployee({
  id,
  reason = null,
  effectiveDate = null,
  actorId = null,
  req = null,
} = {}) {
  return sequelize.transaction(async (transaction) => {
    const employee = await Employee.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!employee) fail("Employee not found.", 404, "HR_NOT_FOUND");

    if (employee.status === "inactive") {
      fail("That employee is already inactive.", 409, "HR_ALREADY_INACTIVE");
    }

    const previousStatus = employee.status;
    const separationDate =
      effectiveDate && isDateOnly(effectiveDate) ? effectiveDate : localDate();
    const trimmedReason = trimOrNull(reason);

    await employee.update(
      {
        status: "inactive",
        separationDate,
        separationReason: trimmedReason,
      },
      { transaction }
    );

    await createStatusHistory(employee, {
      fromStatus: previousStatus,
      reason: trimmedReason || "Employee deactivated",
      actorId,
      transaction,
    });

    await recordAudit({
      userId: actorId,
      action: "employee.deactivate",
      module: "hr",
      entityType: "employee",
      entityId: employee.id,
      description: `Deactivated employee ${employee.employeeNo}`,
      metadata: { previousStatus, separationDate, reason: trimmedReason },
      req,
      transaction,
    });

    return employee;
  });
}

export async function listEmployees({
  q = "",
  departmentId = null,
  positionId = null,
  status = "",
  page = 1,
  pageSize = EMPLOYEE_PAGE_SIZE,
  order = null,
} = {}) {
  const where = {};
  const search = trimString(q);
  if (search) {
    const like = `%${search}%`;
    where[Op.or] = [
      { firstName: { [Op.like]: like } },
      { lastName: { [Op.like]: like } },
      { employeeNo: { [Op.like]: like } },
      { email: { [Op.like]: like } },
    ];
  }
  if (departmentId) where.departmentId = departmentId;
  if (positionId) where.positionId = positionId;
  if (status && EMPLOYEE_STATUSES.includes(status)) where.status = status;

  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const size = Math.min(100, Math.max(5, Number.parseInt(pageSize, 10) || EMPLOYEE_PAGE_SIZE));

  const { rows, count } = await Employee.findAndCountAll({
    where,
    include: [
      { model: Department, as: "department", attributes: ["id", "name"] },
      { model: Position, as: "position", attributes: ["id", "title"] },
      {
        model: User,
        as: "account",
        attributes: ["id", "name", "isActive"],
        required: false,
      },
    ],
    order:
      order && order.length
        ? [...order, ["id", "ASC"]]
        : [
            ["lastName", "ASC"],
            ["firstName", "ASC"],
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

export async function getEmployeeDetail(id) {
  const employee = await Employee.findByPk(id, {
    include: [
      { model: Department, as: "department", attributes: ["id", "name"] },
      { model: Position, as: "position", attributes: ["id", "title", "departmentId"] },
      {
        model: User,
        as: "account",
        attributes: ["id", "name", "email", "isActive", "lastLoginAt"],
        required: false,
      },
    ],
  });
  if (!employee) fail("Employee not found.", 404, "HR_NOT_FOUND");

  const history = await EmployeeStatusHistory.findAll({
    where: { employeeId: employee.id },
    include: [{ model: User, as: "changedByUser", attributes: ["id", "name"] }],
    // `id` is the stable append order; ordering by the mapped createdAt
    // attribute would emit `createdAt` and fail on this snake_case table.
    order: [["id", "DESC"]],
    limit: 30,
  });

  return { employee, history };
}

export async function activeEmployeeOptions() {
  return Employee.findAll({
    where: { status: { [Op.in]: ["active", "on_leave"] } },
    attributes: ["id", "employeeNo", "firstName", "lastName", "status", "departmentId"],
    order: [
      ["lastName", "ASC"],
      ["firstName", "ASC"],
    ],
  });
}

export async function orgOptions() {
  const [departments, positions] = await Promise.all([
    Department.findAll({
      attributes: ["id", "name"],
      order: [["name", "ASC"]],
    }),
    Position.findAll({
      attributes: ["id", "departmentId", "title"],
      order: [
        ["departmentId", "ASC"],
        ["title", "ASC"],
      ],
    }),
  ]);
  return { departments, positions };
}

export default {
  createEmployee,
  updateEmployee,
  deactivateEmployee,
  listEmployees,
  getEmployeeDetail,
  activeEmployeeOptions,
  orgOptions,
  normalizeEmployeeInput,
  EMPLOYEE_STATUSES,
  PAY_TYPES,
};
