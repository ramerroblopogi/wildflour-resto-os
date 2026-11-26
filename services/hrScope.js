import { can } from "../middleware/auth.js";
import { HrError } from "./hrValidation.js";

/**
 * Data-visibility rules for HR.
 *
 * Two independent axes:
 *   • module permission (role_permissions.hr.*) decides which pages/actions a
 *     role may use at all;
 *   • record scope decides which rows an authenticated employee may read.
 *
 * Contact details and pay rate are "sensitive" and are only rendered to the
 * employee themselves or to a role with hr.update (HR Staff, Manager, Admin).
 */
export function isHrManager(user) {
  return can(user, "hr", "update");
}

export function canManageHr(user, action = "view") {
  return can(user, "hr", action);
}

/** The employee record linked to the signed-in account, or null. */
export function selfEmployee(user) {
  return user?.employee || null;
}

export function requireSelfEmployee(user) {
  const employee = selfEmployee(user);
  if (!employee) {
    throw new HrError(
      "Your account is not linked to an employee record. Ask HR to link it.",
      { status: 403, code: "HR_NO_EMPLOYEE_LINK" }
    );
  }
  return employee;
}

export function canViewEmployee(user, employee) {
  if (!employee) return false;
  if (canManageHr(user, "view")) return true;
  return Boolean(selfEmployee(user) && selfEmployee(user).id === employee.id);
}

export function canViewSensitive(user, employee) {
  if (!employee) return false;
  if (isHrManager(user)) return true;
  return Boolean(selfEmployee(user) && selfEmployee(user).id === employee.id);
}

/** True when the caller may read this employee's attendance/shift/leave rows. */
export function canReadEmployeeRecords(user, employeeId) {
  if (canManageHr(user, "view")) return true;
  return Boolean(selfEmployee(user) && selfEmployee(user).id === Number(employeeId));
}

export function assertCanReadEmployeeRecords(user, employeeId) {
  if (!canReadEmployeeRecords(user, employeeId)) {
    throw new HrError("You may only view your own HR records.", {
      status: 403,
      code: "HR_FORBIDDEN_SCOPE",
    });
  }
}

/**
 * Sensitive contact fields, stripped from anything a list/directory view
 * renders. Profile pages decide per field with `canViewSensitive`.
 */
export function publicEmployeeFields(employee) {
  if (!employee) return null;
  const plain = typeof employee.get === "function" ? employee.get({ plain: true }) : employee;
  return {
    id: plain.id,
    employeeNo: plain.employeeNo,
    firstName: plain.firstName,
    lastName: plain.lastName,
    status: plain.status,
    hireDate: plain.hireDate,
    departmentId: plain.departmentId,
    positionId: plain.positionId,
    department: plain.department || null,
    position: plain.position || null,
    account: plain.account
      ? { id: plain.account.id, name: plain.account.name, isActive: plain.account.isActive }
      : null,
  };
}

export default {
  isHrManager,
  canManageHr,
  selfEmployee,
  requireSelfEmployee,
  canViewEmployee,
  canViewSensitive,
  canReadEmployeeRecords,
  assertCanReadEmployeeRecords,
};
