import crypto from "node:crypto";
import { Op, QueryTypes } from "sequelize";
import {
  sequelize,
  MenuItem,
  PosOrder,
  PosOrderItem,
  Payment,
  PosShift,
  PosReceipt,
  PosRefund,
  Employee,
  Reservation,
  ReservationTable,
  ReservationStatusHistory,
  RestaurantTable,
} from "../models/index.js";
import { getSettings, parseNumber } from "./settingsService.js";
import { computeTotals, round2, toCents, fromCents, changeFor } from "./pricingService.js";
import { nextDocumentNumber } from "./sequenceService.js";
import { issueReceipt } from "./receiptService.js";
import { recordAudit } from "./auditService.js";
import {
  InventoryError,
  postSaleConsumption,
  restoreSaleConsumption,
} from "./inventoryService.js";

const PAYMENT_METHODS = ["cash", "gcash", "maya", "bank_transfer", "card_external"];
const DISCOUNT_TYPES = ["senior", "pwd"];

/** Business-rule failure with an HTTP status. */
export class PosError extends Error {
  constructor(message, { status = 400, code = "POS_ERROR", details = null } = {}) {
    super(message);
    this.name = "PosError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Reads the pricing configuration. Settings are never trusted from the form. */
export async function loadPosSettings() {
  const values = await getSettings([
    "tax_rate",
    "service_charge_rate",
    "senior_discount_rate",
    "pwd_discount_rate",
    "pos_terminal_id",
    "currency",
  ]);
  return {
    taxRate: parseNumber(values.tax_rate, 12),
    serviceChargeRate: parseNumber(values.service_charge_rate, 0),
    seniorRate: parseNumber(values.senior_discount_rate, 20),
    pwdRate: parseNumber(values.pwd_discount_rate, 20),
    terminalId: values.pos_terminal_id || "POS-1",
    currency: values.currency || "PHP",
  };
}

export function discountRateFor(settings, discountType) {
  if (discountType === "senior") return settings.seniorRate;
  if (discountType === "pwd") return settings.pwdRate;
  return 0;
}

function assertMoney(value, label, { min = 0, max = 1000000 } = {}) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < min || amount > max) {
    throw new PosError(`${label} must be between ${min} and ${max}.`, {
      code: "INVALID_AMOUNT",
    });
  }
  return round2(amount);
}

function requireReason(reason, label = "A reason") {
  const text = String(reason || "").trim();
  if (text.length < 5) {
    throw new PosError(`${label} of at least 5 characters is required.`, {
      code: "REASON_REQUIRED",
    });
  }
  return text.slice(0, 255);
}

/** Keeps only enough of an ID/reference to help a human, never the full value. */
export function maskReference(value) {
  const text = String(value || "").trim();
  if (text.length <= 4) return "*".repeat(text.length);
  return `${text.slice(0, 2)}${"*".repeat(Math.max(2, text.length - 6))}${text.slice(-4)}`;
}

export async function findOpenShift({ terminal, transaction, lock = false } = {}) {
  return PosShift.findOne({
    where: { status: "open", ...(terminal ? { terminal } : {}) },
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "firstName", "lastName", "employeeNo"],
      },
    ],
    order: [["openedAt", "DESC"]],
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
}

/**
 * A sale may only be recorded by an active employee on their own open shift.
 * Managers/administrators without an employee record can still approve, void
 * and refund — those paths do not call this helper.
 */
export async function resolveOperator(user, { transaction } = {}) {
  if (!user?.employeeId) {
    throw new PosError(
      "Your account is not linked to an employee record, so it cannot record sales. Ask HR to link it, or use a cashier account.",
      { status: 409, code: "NO_EMPLOYEE" }
    );
  }
  const employee = await Employee.findByPk(user.employeeId, { transaction });
  if (!employee || employee.status !== "active") {
    throw new PosError(
      "Your employee record is not active, so sales cannot be recorded under it.",
      { status: 409, code: "INACTIVE_EMPLOYEE" }
    );
  }

  const shift = await findOpenShift({ transaction, lock: Boolean(transaction) });
  if (!shift) {
    throw new PosError(
      "No cashier shift is open. Open a shift with an opening float before taking orders.",
      { status: 409, code: "NO_OPEN_SHIFT" }
    );
  }
  if (shift.employeeId !== employee.id) {
    throw new PosError(
      `Terminal ${shift.terminal} is open under another cashier. Close that shift before using this terminal.`,
      { status: 409, code: "TERMINAL_IN_USE" }
    );
  }
  return { employee, shift };
}

export async function openShift({ user, openingFloat = 0, notes = null } = {}) {
  if (!user?.employeeId) {
    throw new PosError(
      "Your account is not linked to an employee record, so a cashier shift cannot be opened.",
      { status: 409, code: "NO_EMPLOYEE" }
    );
  }
  const employee = await Employee.findByPk(user.employeeId);
  if (!employee || employee.status !== "active") {
    throw new PosError("Only an active employee can open a cashier shift.", {
      status: 409,
      code: "INACTIVE_EMPLOYEE",
    });
  }

  const settings = await loadPosSettings();
  const float = assertMoney(openingFloat, "Opening float");

  return sequelize.transaction(async (transaction) => {
    const existing = await findOpenShift({
      terminal: settings.terminalId,
      transaction,
      lock: true,
    });
    if (existing) {
      throw new PosError(
        `Terminal ${settings.terminalId} already has an open shift. Close it before opening a new one.`,
        { status: 409, code: "SHIFT_ALREADY_OPEN", details: { shiftId: existing.id } }
      );
    }
    const mine = await findOpenShift({ transaction, lock: true });
    if (mine) {
      throw new PosError(
        `You already have an open shift on terminal ${mine.terminal}.`,
        { status: 409, code: "SHIFT_ALREADY_OPEN", details: { shiftId: mine.id } }
      );
    }

    const shift = await PosShift.create(
      {
        employeeId: employee.id,
        terminal: settings.terminalId,
        openedBy: user.id,
        openedAt: new Date(),
        openingFloat: float,
        status: "open",
        notes: notes ? String(notes).slice(0, 255) : null,
      },
      { transaction }
    );

    await recordAudit({
      userId: user.id,
      action: "pos.shift.open",
      module: "pos",
      entityType: "pos_shift",
      entityId: shift.id,
      description: `Opened ${settings.terminalId} with float ₱${float.toFixed(2)}`,
      metadata: { terminal: settings.terminalId, openingFloat: float, employeeId: employee.id },
      req: null,
      transaction,
    });

    return shift;
  });
}

/** Cash reconciliation for one shift. Derived from recorded rows, never cached. */
export async function getShiftSummary(shiftId) {
  const shift = await PosShift.findByPk(shiftId);
  if (!shift) throw new PosError("Shift not found.", { status: 404, code: "SHIFT_NOT_FOUND" });

  const paymentRows = await sequelize.query(
    "SELECT method, status, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total " +
      "FROM payments WHERE shift_id = ? GROUP BY method, status",
    { replacements: [shiftId], type: QueryTypes.SELECT }
  );
  const refundRows = await sequelize.query(
    "SELECT r.method, COUNT(*) AS count, COALESCE(SUM(r.amount), 0) AS total " +
      "FROM pos_refunds r JOIN pos_orders o ON o.id = r.order_id " +
      "WHERE o.shift_id = ? AND r.status = 'processed' GROUP BY r.method",
    { replacements: [shiftId], type: QueryTypes.SELECT }
  );

  const byMethod = {};
  let cashSales = 0;
  let totalSales = 0;
  let paymentCount = 0;
  for (const row of paymentRows) {
    const total = round2(row.total);
    if (row.status === "recorded") {
      byMethod[row.method] = round2((byMethod[row.method] || 0) + total);
      totalSales = round2(totalSales + total);
      paymentCount += Number(row.count);
      if (row.method === "cash") cashSales = round2(cashSales + total);
    }
  }

  const refundsByMethod = {};
  let cashRefunds = 0;
  let refundTotal = 0;
  for (const row of refundRows) {
    const total = round2(row.total);
    refundsByMethod[row.method] = round2((refundsByMethod[row.method] || 0) + total);
    refundTotal = round2(refundTotal + total);
    if (row.method === "cash") cashRefunds = round2(cashRefunds + total);
  }

  const openingFloat = round2(shift.openingFloat);
  const expectedCash = round2(openingFloat + cashSales - cashRefunds);

  const [orderCount] = await sequelize.query(
    "SELECT COUNT(*) AS total FROM pos_orders WHERE shift_id = ? AND status IN ('open','paid')",
    { replacements: [shiftId], type: QueryTypes.SELECT }
  );

  return {
    shift,
    openingFloat,
    cashSales,
    cashRefunds,
    refundTotal,
    totalSales,
    paymentCount,
    expectedCash,
    orderCount: Number(orderCount?.total || 0),
    byMethod,
    refundsByMethod,
  };
}

export async function closeShift({ user, shiftId, closingCash, notes = null }) {
  const counted = assertMoney(closingCash, "Counted closing cash");
  return sequelize.transaction(async (transaction) => {
    const shift = await PosShift.findByPk(shiftId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!shift) throw new PosError("Shift not found.", { status: 404, code: "SHIFT_NOT_FOUND" });
    if (shift.status !== "open") {
      throw new PosError("This shift is already closed.", {
        status: 409,
        code: "SHIFT_CLOSED",
      });
    }

    const summary = await getShiftSummary(shift.id);
    const variance = round2(counted - summary.expectedCash);

    await shift.update(
      {
        status: "closed",
        closedAt: new Date(),
        closedBy: user.id,
        closingCash: counted,
        expectedCash: summary.expectedCash,
        variance,
        notes: notes ? String(notes).slice(0, 255) : shift.notes,
      },
      { transaction }
    );

    await recordAudit({
      userId: user.id,
      action: "pos.shift.close",
      module: "pos",
      entityType: "pos_shift",
      entityId: shift.id,
      description: `Closed ${shift.terminal}: expected ₱${summary.expectedCash.toFixed(2)}, counted ₱${counted.toFixed(2)}, variance ₱${variance.toFixed(2)}`,
      metadata: {
        terminal: shift.terminal,
        expectedCash: summary.expectedCash,
        closingCash: counted,
        variance,
        cashSales: summary.cashSales,
        cashRefunds: summary.cashRefunds,
      },
      transaction,
    });

    return { shift, summary, variance, closingCash: counted };
  });
}

function normaliseLines(items = []) {
  if (!Array.isArray(items) || !items.length) {
    throw new PosError("Add at least one menu item before creating an order.", {
      code: "EMPTY_CART",
    });
  }
  if (items.length > 50) {
    throw new PosError("An order may contain at most 50 lines.", { code: "CART_TOO_LARGE" });
  }

  const merged = new Map();
  for (const raw of items) {
    const menuItemId = Number(raw.menuItemId ?? raw.menu_item_id);
    const quantity = Math.trunc(Number(raw.quantity ?? 1));
    if (!Number.isInteger(menuItemId) || menuItemId <= 0) {
      throw new PosError("One of the cart items is invalid.", { code: "INVALID_ITEM" });
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new PosError("Item quantity must be a whole number between 1 and 99.", {
        code: "INVALID_QUANTITY",
      });
    }
    const notes = raw.notes ? String(raw.notes).trim().slice(0, 255) : null;
    const key = `${menuItemId}:${notes || ""}`;
    const current = merged.get(key);
    if (current) current.quantity += quantity;
    else merged.set(key, { menuItemId, quantity, notes });
  }

  for (const line of merged.values()) {
    if (line.quantity > 99) {
      throw new PosError("Item quantity must be between 1 and 99.", {
        code: "INVALID_QUANTITY",
      });
    }
  }
  return [...merged.values()];
}

/**
 * One dropdown, two stored facts. `pos_orders.order_type` only knows
 * dine_in | takeaway, so a reserved booking is stored as dine_in with a
 * reservation attached. A walk-in order must never carry reservation data.
 *
 * "dine_in" stays accepted for older callers: a reservation ID passed with it
 * still means reserved, which keeps the pre-existing behaviour intact.
 */
export function resolveOrderMode({ orderType = "dine_in", reservationId = null } = {}) {
  const requested = String(orderType || "dine_in").trim().toLowerCase();
  const legacyReserved = requested === "dine_in" && Boolean(reservationId);

  if (requested === "reserved" || legacyReserved) {
    const id = Number(reservationId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new PosError("Choose a seated reservation for a reserved order.", {
        status: 422,
        code: "RESERVATION_REQUIRED",
      });
    }
    return { mode: "reserved", orderType: "dine_in", reservationId: id };
  }
  if (requested === "walk_in" || requested === "dine_in") {
    return { mode: "walk_in", orderType: "dine_in", reservationId: null };
  }
  if (requested === "takeaway") {
    return { mode: "walk_in", orderType: "takeaway", reservationId: null };
  }
  throw new PosError("Order type must be walk-in, reserved or takeaway.", {
    code: "INVALID_ORDER_TYPE",
  });
}

export async function createOrder({
  user,
  items = [],
  orderType = "dine_in",
  tableId = null,
  reservationId = null,
  guestLabel = null,
  notes = null,
} = {}) {
  const lines = normaliseLines(items);
  /* Walk-in and takeaway drop any reservation data the browser still posted. */
  const mode = resolveOrderMode({ orderType, reservationId });

  const settings = await loadPosSettings();

  return sequelize.transaction(async (transaction) => {
    const { employee, shift } = await resolveOperator(user, { transaction });

    const ids = [...new Set(lines.map((line) => line.menuItemId))];
    const menuItems = await MenuItem.findAll({
      where: { id: { [Op.in]: ids } },
      transaction,
    });
    const menuById = new Map(menuItems.map((item) => [item.id, item]));

    for (const line of lines) {
      const menuItem = menuById.get(line.menuItemId);
      if (!menuItem) {
        throw new PosError(`Menu item #${line.menuItemId} no longer exists.`, {
          status: 409,
          code: "MENU_ITEM_MISSING",
        });
      }
      if (!menuItem.isActive || !menuItem.isAvailable) {
        throw new PosError(`${menuItem.name} is not available right now.`, {
          status: 409,
          code: "MENU_ITEM_UNAVAILABLE",
        });
      }
    }

    let reservation = null;
    if (mode.reservationId) {
      reservation = await Reservation.findByPk(mode.reservationId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!reservation) {
        throw new PosError("Reservation not found.", {
          status: 404,
          code: "RESERVATION_NOT_FOUND",
        });
      }
      if (reservation.status !== "seated") {
        throw new PosError(
          "Only a seated reservation can be turned into a POS order. Seat the guest first.",
          { status: 409, code: "RESERVATION_NOT_SEATED" }
        );
      }
      const duplicate = await PosOrder.findOne({
        where: {
          reservationId: reservation.id,
          status: { [Op.notIn]: ["voided", "refunded"] },
        },
        transaction,
      });
      if (duplicate) {
        throw new PosError(
          `Reservation ${reservation.code} already has active order ${duplicate.orderNo}.`,
          { status: 409, code: "RESERVATION_ALREADY_ORDERED" }
        );
      }
    }

    const resolvedTableId = tableId || reservation?.tableId || null;
    if (resolvedTableId) {
      const table = await RestaurantTable.findByPk(resolvedTableId, { transaction });
      if (!table || table.status === "inactive") {
        throw new PosError("The selected table is not available.", {
          status: 409,
          code: "TABLE_UNAVAILABLE",
        });
      }
    }

    const totalLines = lines.map((line) => {
      const menuItem = menuById.get(line.menuItemId);
      const unitPrice = round2(menuItem.price);
      const lineTotal = round2(unitPrice * line.quantity);
      return {
        menuItemId: menuItem.id,
        itemName: menuItem.name,
        unitPrice,
        quantity: line.quantity,
        lineTotal,
        notes: line.notes,
        isTaxable: menuItem.isTaxable !== false,
      };
    });

    const totals = computeTotals({
      lines: totalLines,
      discountType: "none",
      taxRate: settings.taxRate,
      serviceChargeRate: settings.serviceChargeRate,
    });

    const orderNo = await nextDocumentNumber({
      scope: "order",
      transaction,
    });

    let order;
    try {
      order = await PosOrder.create(
        {
          orderNo,
          orderType: mode.orderType,
        tableId: resolvedTableId,
        reservationId: reservation?.id || null,
        activeReservationKey: reservation?.id || null,
        cashierEmployeeId: employee.id,
        shiftId: shift.id,
        status: "open",
        guestLabel: (reservation?.guestName || guestLabel || "").trim().slice(0, 120) || null,
        subtotal: totals.subtotal,
        discountType: "none",
        discountRate: 0,
        discountAmount: 0,
        discountStatus: "not_required",
        taxRate: totals.taxRate,
        taxAmount: totals.taxAmount,
        serviceCharge: totals.serviceCharge,
        total: totals.total,
          notes: notes ? String(notes).trim().slice(0, 400) : null,
          createdBy: user.id,
        },
        { transaction }
      );
    } catch (error) {
      if (error.name === "SequelizeUniqueConstraintError") {
        throw new PosError(
          reservation
            ? `Reservation ${reservation.code} already has an active POS order.`
            : "This order collided with another sale. Please try again.",
          { status: 409, code: "ORDER_CONFLICT" }
        );
      }
      throw error;
    }

    await PosOrderItem.bulkCreate(
      totalLines.map((line) => ({ ...line, orderId: order.id })),
      { transaction, validate: true }
    );

    await recordAudit({
      userId: user.id,
      action: "pos.order.create",
      module: "pos",
      entityType: "pos_order",
      entityId: order.id,
      description: `Created ${order.orderNo} (${totalLines.length} line(s), ₱${totals.total.toFixed(2)})`,
      metadata: {
        orderNo: order.orderNo,
        orderType: order.orderType,
        orderMode: mode.mode,
        subtotal: totals.subtotal,
        taxAmount: totals.taxAmount,
        total: totals.total,
        reservationId: reservation?.id || null,
      },
      transaction,
    });

    order.cashierLabel = `${employee.firstName} ${employee.lastName}`;
    return order;
  });
}

async function loadOrder(orderId, { transaction, lock = false, withRelations = true } = {}) {
  const include = withRelations
    ? [
        { model: PosOrderItem, as: "items" },
        { model: Payment, as: "payments" },
        { model: PosReceipt, as: "receipt" },
        { model: PosRefund, as: "refunds" },
        { model: Reservation, as: "reservation", attributes: ["id", "code", "guestName", "status"] },
        { model: RestaurantTable, as: "table", attributes: ["id", "label"] },
        { model: Employee, as: "cashier", attributes: ["id", "firstName", "lastName", "employeeNo"] },
        { model: PosShift, as: "shift", attributes: ["id", "terminal", "status"] },
      ]
    : [];
  const order = await PosOrder.findByPk(orderId, {
    include,
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!order) throw new PosError("Order not found.", { status: 404, code: "ORDER_NOT_FOUND" });
  if (order.cashier) {
    order.cashierLabel = `${order.cashier.firstName} ${order.cashier.lastName}`;
  }
  if (order.table) order.tableLabel = order.table.label;
  return order;
}

function totalsForOrder(order, settings, discountType, discountRate) {
  return computeTotals({
    lines: (order.items || []).map((item) => ({
      unitPrice: item.unitPrice,
      quantity: item.quantity,
      isTaxable: item.isTaxable !== false,
    })),
    discountType,
    discountRate,
    taxRate: settings.taxRate,
    serviceChargeRate: settings.serviceChargeRate,
  });
}

export async function applyDiscount({
  user,
  orderId,
  discountType,
  reference,
  holderName,
} = {}) {
  if (!DISCOUNT_TYPES.includes(discountType)) {
    throw new PosError("Discount type must be Senior Citizen or PWD.", {
      code: "INVALID_DISCOUNT_TYPE",
    });
  }
  const idReference = String(reference || "").trim();
  if (idReference.length < 4 || idReference.length > 80) {
    throw new PosError(
      "Record the Senior Citizen / PWD ID number (4–80 characters).",
      { code: "DISCOUNT_REFERENCE_REQUIRED" }
    );
  }
  const holder = String(holderName || "").trim();
  if (holder.length < 2) {
    throw new PosError("Record the name on the discount ID.", {
      code: "DISCOUNT_HOLDER_REQUIRED",
    });
  }

  const settings = await loadPosSettings();
  const rate = discountRateFor(settings, discountType);

  return sequelize.transaction(async (transaction) => {
    const order = await loadOrder(orderId, { transaction, lock: true });
    if (order.status !== "open") {
      throw new PosError("A discount can only be requested on an open order.", {
        status: 409,
        code: "ORDER_NOT_OPEN",
      });
    }
    const recorded = (order.payments || []).filter((p) => p.status === "recorded");
    if (recorded.length) {
      throw new PosError("A discount cannot be added after a payment is recorded.", {
        status: 409,
        code: "ORDER_ALREADY_PAID",
      });
    }

    const totals = totalsForOrder(order, settings, discountType, rate);
    await order.update(
      {
        discountType,
        discountRate: rate,
        discountAmount: totals.discountAmount,
        discountStatus: "pending",
        discountReference: idReference,
        discountHolderName: holder.slice(0, 120),
        discountApprovedBy: null,
        discountApprovedAt: null,
        taxAmount: totals.taxAmount,
        serviceCharge: totals.serviceCharge,
        total: totals.total,
      },
      { transaction }
    );

    await recordAudit({
      userId: user.id,
      action: "pos.discount.request",
      module: "pos",
      entityType: "pos_order",
      entityId: order.id,
      description: `${discountType === "senior" ? "Senior" : "PWD"} discount requested on ${order.orderNo}`,
      metadata: {
        orderNo: order.orderNo,
        discountType,
        rate,
        reference: maskReference(idReference),
        discountAmount: totals.discountAmount,
        total: totals.total,
      },
      transaction,
    });

    return { order, totals };
  });
}

export async function decideDiscount({ user, orderId, decision } = {}) {
  if (!["approve", "reject"].includes(decision)) {
    throw new PosError("Decision must be approve or reject.", {
      code: "INVALID_DECISION",
    });
  }
  const settings = await loadPosSettings();

  return sequelize.transaction(async (transaction) => {
    const order = await loadOrder(orderId, { transaction, lock: true });
    if (order.status !== "open") {
      throw new PosError("Only an open order can be reviewed.", {
        status: 409,
        code: "ORDER_NOT_OPEN",
      });
    }
    if (order.discountStatus !== "pending") {
      throw new PosError("This order has no discount waiting for approval.", {
        status: 409,
        code: "NO_PENDING_DISCOUNT",
      });
    }

    // Separation of duties: the person who captured or created the order cannot
    // also approve its financial discount.
    const capturedByApprover =
      order.createdBy === user.id ||
      (user.employeeId && order.cashierEmployeeId === user.employeeId);
    if (capturedByApprover) {
      throw new PosError(
        "You cannot approve a discount on an order you created or captured. Ask another administrator to review it.",
        { status: 403, code: "SELF_APPROVAL_BLOCKED" }
      );
    }

    if (decision === "approve") {
      const totals = totalsForOrder(
        order,
        settings,
        order.discountType,
        Number(order.discountRate)
      );
      await order.update(
        {
          discountStatus: "approved",
          discountApprovedBy: user.id,
          discountApprovedAt: new Date(),
          discountAmount: totals.discountAmount,
          taxAmount: totals.taxAmount,
          total: totals.total,
        },
        { transaction }
      );
    } else {
      const totals = totalsForOrder(order, settings, "none", 0);
      await order.update(
        {
          discountStatus: "rejected",
          discountType: "none",
          discountRate: 0,
          discountAmount: 0,
          discountApprovedBy: user.id,
          discountApprovedAt: new Date(),
          taxAmount: totals.taxAmount,
          total: totals.total,
        },
        { transaction }
      );
    }

    await recordAudit({
      userId: user.id,
      action: `pos.discount.${decision}`,
      module: "pos",
      entityType: "pos_order",
      entityId: order.id,
      description: `${decision === "approve" ? "Approved" : "Rejected"} discount on ${order.orderNo}`,
      metadata: {
        orderNo: order.orderNo,
        discountType: order.discountType,
        reference: maskReference(order.discountReference),
        total: round2(order.total),
      },
      transaction,
    });

    return order;
  });
}

/**
 * Reservation → POS handoff completion. A fully paid reservation-linked order
 * marks the booking completed and releases its tables in the same transaction.
 */
async function completeReservationForOrder({ order, user, transaction }) {
  if (!order.reservationId) return null;
  const reservation = await Reservation.findByPk(order.reservationId, {
    include: [{ model: ReservationTable, as: "tableAssignments" }],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!reservation || reservation.status !== "seated") return reservation;

  await reservation.update(
    { status: "completed", completedAt: new Date() },
    { transaction }
  );

  for (const assignment of reservation.tableAssignments || []) {
    await RestaurantTable.update(
      { status: "available" },
      { where: { id: assignment.tableId, status: "occupied" }, transaction }
    );
  }

  await ReservationStatusHistory.create(
    {
      reservationId: reservation.id,
      fromStatus: "seated",
      toStatus: "completed",
      changedBy: user.id,
      reason: `Paid through POS order ${order.orderNo}`,
    },
    { transaction }
  );

  await recordAudit({
    userId: user.id,
    action: "reservation.completed_by_pos",
    module: "reservations",
    entityType: "reservation",
    entityId: reservation.id,
    description: `Reservation ${reservation.code} completed by payment ${order.orderNo}`,
    metadata: { orderNo: order.orderNo, tableIds: (reservation.tableAssignments || []).map((row) => row.tableId) },
    transaction,
  });
  return reservation;
}

function asPosError(error) {
  if (error instanceof InventoryError) {
    return new PosError(error.message, {
      status: error.status,
      code: error.code,
      details: error.details,
    });
  }
  return error;
}

export async function recordPayment({
  user,
  orderId,
  method = "cash",
  amount = null,
  tendered = null,
  referenceNo = null,
  requestKey = null,
  notes = null,
} = {}) {
  if (!PAYMENT_METHODS.includes(method)) {
    throw new PosError("Unsupported payment method.", { code: "INVALID_METHOD" });
  }
  const key = String(requestKey || crypto.randomUUID()).slice(0, 64);
  const settings = await loadPosSettings();

  return sequelize.transaction(async (transaction) => {
    const { employee, shift } = await resolveOperator(user, { transaction });
    const order = await loadOrder(orderId, { transaction, lock: true });

    if (order.shiftId && order.shiftId !== shift.id) {
      throw new PosError("This order belongs to a different cashier shift.", {
        status: 409,
        code: "ORDER_SHIFT_MISMATCH",
      });
    }
    // Idempotent retry: a repeated key for this same order returns the original
    // payment, even if that first request already completed the order.
    const existingByKey = await Payment.findOne({
      where: { requestKey: key, orderId: order.id },
      transaction,
    });
    if (existingByKey) {
      const receipt = await PosReceipt.findOne({ where: { orderId: order.id }, transaction });
      return {
        payment: existingByKey,
        order,
        receipt,
        duplicate: true,
        changeDue: round2(existingByKey.changeDue || 0),
      };
    }

    if (order.status !== "open") {
      throw new PosError(
        order.status === "paid"
          ? "This order is already fully paid."
          : "This order can no longer accept payments.",
        { status: 409, code: "ORDER_NOT_OPEN" }
      );
    }
    if (order.discountStatus === "pending") {
      throw new PosError(
        "The Senior/PWD discount on this order still needs Admin approval before payment.",
        { status: 409, code: "DISCOUNT_PENDING_APPROVAL" }
      );
    }

    const recorded = (order.payments || []).filter((payment) => payment.status === "recorded");
    const paidCents = recorded.reduce((sum, payment) => sum + toCents(payment.amount), 0);
    const remaining = Math.max(0, toCents(order.total) - paidCents);
    if (remaining === 0) {
      throw new PosError("This order has no remaining balance.", {
        status: 409,
        code: "ORDER_ALREADY_PAID",
      });
    }

    const requested = amount === null || amount === undefined || amount === ""
      ? fromCents(remaining)
      : assertMoney(amount, "Payment amount", { min: 0.01 });
    let applied = toCents(requested);
    if (applied > remaining) {
      throw new PosError(
        `Payment exceeds the remaining balance of ₱${fromCents(remaining).toFixed(2)}.`,
        { status: 409, code: "PAYMENT_EXCEEDS_BALANCE" }
      );
    }

    let changeDue = 0;
    let tenderedValue = null;
    if (method === "cash") {
      const counted = tendered === null || tendered === undefined || tendered === ""
        ? fromCents(applied)
        : assertMoney(tendered, "Cash tendered", { min: 0.01 });
      if (toCents(counted) < applied) {
        throw new PosError("Cash tendered is less than the amount applied.", {
          code: "CASH_UNDER_TENDERED",
        });
      }
      tenderedValue = counted;
      changeDue = changeFor(counted, fromCents(applied));
    } else {
      const reference = String(referenceNo || "").trim();
      if (reference.length < 4) {
        throw new PosError(
          "A reference number is required for GCash, Maya, bank transfer and external card payments.",
          { code: "REFERENCE_REQUIRED" }
        );
      }
    }

    let payment;
    try {
      payment = await Payment.create(
        {
          orderId: order.id,
          shiftId: shift.id,
          method,
          amount: fromCents(applied),
          tendered: tenderedValue,
          changeDue,
          referenceNo: referenceNo ? String(referenceNo).trim().slice(0, 80) : null,
          status: "recorded",
          processedBy: user.id,
          notes: notes ? String(notes).trim().slice(0, 255) : null,
          paidAt: new Date(),
          requestKey: key,
        },
        { transaction }
      );
    } catch (error) {
      if (error.name === "SequelizeUniqueConstraintError") {
        const raced = await Payment.findOne({ where: { requestKey: key }, transaction });
        if (raced) {
          const racedReceipt = await PosReceipt.findOne({
            where: { orderId: order.id },
            transaction,
          });
          return {
            payment: raced,
            order,
            receipt: racedReceipt,
            duplicate: true,
            changeDue: round2(raced.changeDue || 0),
          };
        }
      }
      throw error;
    }

    const newPaidCents = paidCents + applied;
    let receipt = null;
    let stockResult = null;
    if (newPaidCents >= toCents(order.total)) {
      await order.update(
        { status: "paid", completedAt: new Date() },
        { transaction }
      );
      // Exactly-once ingredient consumption. A shortage rolls the whole
      // payment back, so money is never taken for stock that does not exist.
      try {
        stockResult = await postSaleConsumption({
          orderId: order.id,
          user,
          transaction,
        });
      } catch (error) {
        throw asPosError(error);
      }
      await completeReservationForOrder({ order, user, transaction });
      const fullOrder = await loadOrder(order.id, { transaction });
      receipt = await issueReceipt({
        order: fullOrder,
        user,
        transaction,
      });
    }

    await recordAudit({
      userId: user.id,
      action: "pos.payment.record",
      module: "pos",
      entityType: "payment",
      entityId: payment.id,
      description: `Recorded ${method} ₱${round2(payment.amount).toFixed(2)} on ${order.orderNo}`,
      metadata: {
        orderNo: order.orderNo,
        method,
        amount: round2(payment.amount),
        changeDue,
        reference: referenceNo ? maskReference(referenceNo) : null,
        paidInFull: Boolean(receipt),
      },
      transaction,
    });

    return {
      payment,
      order,
      receipt,
      duplicate: false,
      changeDue,
      remaining: fromCents(Math.max(0, toCents(order.total) - newPaidCents)),
      stockLines: stockResult?.lines || 0,
      cashierLabel: `${employee.firstName} ${employee.lastName}`,
    };
  });
}

export async function voidOrder({ user, orderId, reason } = {}) {
  const why = requireReason(reason, "A void reason");
  return sequelize.transaction(async (transaction) => {
    const order = await loadOrder(orderId, { transaction, lock: true });
    if (order.status === "paid") {
      throw new PosError(
        "A paid order must be refunded, not voided. Refunds keep the receipt history intact.",
        { status: 409, code: "ORDER_ALREADY_PAID" }
      );
    }
    if (order.status !== "open") {
      throw new PosError("Only an open order can be voided.", {
        status: 409,
        code: "ORDER_NOT_OPEN",
      });
    }
    const recorded = (order.payments || []).filter((payment) => payment.status === "recorded");
    if (recorded.length) {
      throw new PosError("This order already has payments recorded; process a refund instead.", {
        status: 409,
        code: "ORDER_HAS_PAYMENTS",
      });
    }

    await order.update(
      {
        status: "voided",
        activeReservationKey: null,
        voidedAt: new Date(),
        voidedBy: user.id,
        voidReason: why,
      },
      { transaction }
    );

    await recordAudit({
      userId: user.id,
      action: "pos.order.void",
      module: "pos",
      entityType: "pos_order",
      entityId: order.id,
      description: `Voided ${order.orderNo}: ${why}`,
      metadata: { orderNo: order.orderNo, total: round2(order.total), reason: why },
      transaction,
    });

    return order;
  });
}

export async function refundOrder({ user, orderId, reason, method = "cash" } = {}) {
  const why = requireReason(reason, "A refund reason");
  if (!PAYMENT_METHODS.includes(method)) {
    throw new PosError("Unsupported refund method.", { code: "INVALID_METHOD" });
  }

  return sequelize.transaction(async (transaction) => {
    const order = await loadOrder(orderId, { transaction, lock: true });
    if (order.status !== "paid") {
      throw new PosError("Only a paid order can be refunded.", {
        status: 409,
        code: "ORDER_NOT_PAID",
      });
    }
    const recorded = (order.payments || []).filter((payment) => payment.status === "recorded");
    if (!recorded.length) {
      throw new PosError("This order has no recorded payment to refund.", {
        status: 409,
        code: "NO_PAYMENT",
      });
    }

    const refundNo = await nextDocumentNumber({ scope: "refund", transaction });
    const amount = round2(order.total);
    const primary = recorded.find((payment) => payment.method === method) || recorded[0];

    const refund = await PosRefund.create(
      {
        refundNo,
        orderId: order.id,
        paymentId: primary.id,
        method,
        amount,
        reason: why,
        status: "processed",
        requestedBy: user.id,
        approvedBy: user.id,
        approvedAt: new Date(),
        processedAt: new Date(),
      },
      { transaction }
    );

    await Payment.update(
      { status: "refunded" },
      { where: { orderId: order.id, status: "recorded" }, transaction }
    );
    await order.update({ status: "refunded", activeReservationKey: null }, { transaction });
    try {
      await restoreSaleConsumption({ orderId: order.id, user, transaction });
    } catch (error) {
      throw asPosError(error);
    }

    await recordAudit({
      userId: user.id,
      action: "pos.order.refund",
      module: "pos",
      entityType: "pos_refund",
      entityId: refund.id,
      description: `Refunded ${order.orderNo} (${refundNo}) ₱${amount.toFixed(2)} via ${method}`,
      metadata: {
        orderNo: order.orderNo,
        refundNo,
        amount,
        method,
        reason: why,
      },
      transaction,
    });

    return { refund, order, amount };
  });
}

/** Used by the detail page and receipt view. */
export async function getOrderDetail(orderId) {
  return loadOrder(orderId);
}

export default {
  PosError,
  loadPosSettings,
  discountRateFor,
  resolveOperator,
  openShift,
  getShiftSummary,
  closeShift,
  createOrder,
  applyDiscount,
  decideDiscount,
  recordPayment,
  voidOrder,
  refundOrder,
  getOrderDetail,
  findOpenShift,
  maskReference,
};
