import { Op } from "sequelize";
import {
  sequelize,
  AuditLog,
  Employee,
  User,
  PosOrder,
  PosShift,
  MenuItem,
} from "../models/index.js";
import { createTestUser, uniqueEmail } from "./helpers.js";
import { makeEmployee } from "./p3-helpers.js";
import { openShift } from "../services/posService.js";

/** A login account linked to a fresh active employee. */
export async function makePosUser({ roleSlug = "cashier", employeeStatus = "active", label = "pos" } = {}) {
  const employee = await makeEmployee({ label, status: employeeStatus });
  const email = uniqueEmail(`p4.${roleSlug}`);
  const user = await createTestUser({ email, roleSlug, name: `P4 ${roleSlug}` });
  await user.update({ employeeId: employee.id });
  return { user, employee, email, password: "Test#12345" };
}

/** A login account with no employee record (manager/administrator approvals). */
export async function makePlainUser({ roleSlug = "administrator" } = {}) {
  const email = uniqueEmail(`p4.plain.${roleSlug}`);
  const user = await createTestUser({ email, roleSlug, name: `P4 plain ${roleSlug}` });
  return { user, email, password: "Test#12345" };
}

export async function openShiftFor(user, openingFloat = 0) {
  return openShift({ user, openingFloat });
}

/** First N active, available menu items. */
export async function pickMenuItems(count = 2) {
  return MenuItem.findAll({
    where: { isActive: true, isAvailable: true },
    order: [["id", "ASC"]],
    limit: count,
  });
}

let menuCounter = 0;

/** A disposable menu item. Defaults to the ₱1,120 VAT-inclusive scenario. */
export async function makeMenuItem({ price = 1120, taxable = true, name = null } = {}) {
  menuCounter += 1;
  const suffix = `${Date.now()}${menuCounter}`;
  return MenuItem.create({
    name: name || `P4 Test Item ${suffix}`,
    sku: `P4-${suffix}`,
    description: "Disposable POS fixture",
    price,
    isTaxable: taxable,
    isActive: true,
    isAvailable: true,
  });
}

/** Removes POS rows and accounts created by a suite (orders cascade children). */
export async function cleanupPosFixtures({
  employeeIds = [],
  userIds = [],
  menuItemIds = [],
} = {}) {
  if (employeeIds.length) {
    const orders = await PosOrder.findAll({
      where: { cashierEmployeeId: { [Op.in]: employeeIds } },
      attributes: ["id"],
    });
    const orderIds = orders.map((order) => order.id);
    if (orderIds.length) {
      await PosOrder.destroy({ where: { id: { [Op.in]: orderIds } } });
    }
    await PosShift.destroy({ where: { employeeId: { [Op.in]: employeeIds } } });
  }
  if (userIds.length) {
    await AuditLog.destroy({ where: { userId: { [Op.in]: userIds } } });
  }
  if (employeeIds.length) {
    await Employee.destroy({ where: { id: { [Op.in]: employeeIds } } });
  }
  if (userIds.length) {
    await User.destroy({ where: { id: { [Op.in]: userIds } } });
  }
  if (menuItemIds.length) {
    await MenuItem.destroy({ where: { id: { [Op.in]: menuItemIds } } });
  }
}

export { sequelize };
