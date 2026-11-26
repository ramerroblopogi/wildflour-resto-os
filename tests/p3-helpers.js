import { Op } from "sequelize";
import {
  sequelize,
  Department,
  Position,
  Employee,
  User,
  AuditLog,
} from "../models/index.js";
import { createTestUser, uniqueEmail } from "./helpers.js";
import { localDate, hrInstant } from "../services/hrTime.js";

let counter = 0;

export function uniqueSuffix() {
  counter += 1;
  return `${Date.now().toString().slice(-7)}${counter}`;
}

export async function ensureDepartment(name) {
  const [department] = await Department.findOrCreate({
    where: { name },
    defaults: { name },
  });
  return department;
}

export async function ensurePosition(departmentId, title) {
  const [position] = await Position.findOrCreate({
    where: { departmentId, title },
    defaults: { departmentId, title },
  });
  return position;
}

export async function makeEmployee({
  label = "emp",
  status = "active",
  departmentId = null,
  positionId = null,
  phone = null,
  extra = {},
} = {}) {
  const suffix = uniqueSuffix();
  return Employee.create({
    employeeNo: `T${suffix}`,
    firstName: `P3${label}`,
    lastName: `Tester${suffix.slice(-5)}`,
    email: `p3.${label}.${suffix}@test.local`,
    phone,
    emergencyContact: phone ? `Emergency contact ${phone}` : null,
    status,
    hireDate: "2027-01-04",
    departmentId,
    positionId,
    payType: "hourly",
    ...extra,
  });
}

export async function makeEmployeeUser({ employee, roleSlug = "host", name = "P3 Employee" } = {}) {
  const email = uniqueEmail(`p3.${roleSlug}`);
  const user = await createTestUser({ email, roleSlug, name });
  await user.update({ employeeId: employee.id });
  return { user, email, password: "Test#12345" };
}

/** A deterministic instant for a wall-clock time on the current business date. */
export function todayAt(time) {
  return hrInstant(localDate(), time);
}

export async function cleanupFixtures({
  employeeIds = [],
  userIds = [],
  departmentIds = [],
} = {}) {
  if (employeeIds.length) {
    await AuditLog.destroy({
      where: { module: "hr", entityType: "employee", entityId: { [Op.in]: employeeIds } },
    });
    await Employee.destroy({ where: { id: { [Op.in]: employeeIds } } });
  }
  if (userIds.length) {
    await User.destroy({ where: { id: { [Op.in]: userIds } } });
  }
  if (departmentIds.length) {
    await Department.destroy({ where: { id: { [Op.in]: departmentIds } } });
  }
}

export { sequelize };
