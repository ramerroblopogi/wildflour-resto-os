import { Op } from "sequelize";
import {
  sequelize,
  PosOrder,
  PosOrderItem,
  RestaurantTable,
  Employee,
  User,
} from "../models/index.js";
import { recordAudit } from "./auditService.js";

export const KITCHEN_STATUSES = [
  "pending",
  "accepted",
  "preparing",
  "ready",
  "completed",
  "cancelled",
];

export const KITCHEN_ACTIVE = ["pending", "accepted", "preparing", "ready"];

export class KitchenError extends Error {
  constructor(message, { status = 400, code = "KITCHEN_ERROR" } = {}) {
    super(message);
    this.name = "KitchenError";
    this.status = status;
    this.code = code;
  }
}

function fail(message, status = 400, code = "KITCHEN_ERROR") {
  throw new KitchenError(message, { status, code });
}

function elapsedMinutes(order, now = new Date()) {
  // `createdAt` is remapped to `created_at` in this model, so the attribute
  // name (not the camelCase alias) is what Sequelize exposes.
  const created = order.created_at || order.createdAt || null;
  const start = created ? new Date(created).getTime() : null;
  if (!start) return 0;
  const end = order.kitchenCompletedAt
    ? new Date(order.kitchenCompletedAt).getTime()
    : now.getTime();
  return Math.max(0, Math.round((end - start) / 60000));
}

const ORDER_INCLUDE = [
  { model: PosOrderItem, as: "items" },
  { model: RestaurantTable, as: "table", attributes: ["id", "label"] },
  { model: Employee, as: "cashier", attributes: ["id", "firstName", "lastName"] },
];

/**
 * Kitchen queue. Stock is never touched here: inventory is deducted once by the
 * POS payment flow (`posService.payOrder` → postSaleConsumption), so accepting,
 * preparing or completing an order cannot deduct a second time.
 */
export async function listKitchenOrders({
  scope = "active",
  status = "",
  search = "",
  order = null,
  page = 1,
  pageSize = 24,
} = {}) {
  const where = {};
  if (status && KITCHEN_STATUSES.includes(status)) {
    where.kitchenStatus = status;
  } else {
    where.kitchenStatus = { [Op.in]: scope === "history" ? ["completed", "cancelled"] : KITCHEN_ACTIVE };
  }
  // A kitchen ticket only exists for a real order, not a voided/refunded sale.
  where.status = { [Op.in]: ["open", "paid"] };

  const term = String(search || "").trim().slice(0, 40);
  if (term) {
    where[Op.or] = [
      { orderNo: { [Op.like]: `%${term}%` } },
      { guestLabel: { [Op.like]: `%${term}%` } },
    ];
  }

  const size = Math.min(100, Math.max(6, Number.parseInt(pageSize, 10) || 24));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);

  const { rows, count } = await PosOrder.findAndCountAll({
    where,
    include: ORDER_INCLUDE,
          order:
      order && order.length
        ? [...order, ["id", "ASC"]]
        : scope === "history"
          ? [["kitchenCompletedAt", "DESC"], ["created_at", "DESC"]]
          : [["kitchenPriority", "DESC"], ["created_at", "ASC"]],
    limit: size,
    offset: (safePage - 1) * size,
    distinct: true,
  });

  const now = new Date();
  for (const row of rows) {
    // Plain own property so the template can read it directly.
    row.elapsedMinutes = elapsedMinutes(row, now);
  }

  return {
    rows,
    total: count,
    page: safePage,
    pageSize: size,
    pageCount: Math.max(1, Math.ceil(count / size)),
  };
}

export async function kitchenOrder(orderId) {
  const order = await PosOrder.findByPk(orderId, { include: ORDER_INCLUDE });
  if (!order) fail("Order not found.", 404, "KITCHEN_ORDER_NOT_FOUND");
  order.elapsedMinutes = elapsedMinutes(order);
  return order;
}

const TRANSITIONS = {
  accept: { from: ["pending"], to: "accepted", stamp: "kitchenAcceptedAt" },
  start: { from: ["accepted"], to: "preparing", stamp: "kitchenStartedAt" },
  ready: { from: ["accepted", "preparing"], to: "ready", stamp: "kitchenReadyAt" },
  complete: { from: ["ready"], to: "completed", stamp: "kitchenCompletedAt" },
};

/** One transition, audited. Cancel is separate because it needs a reason. */
export async function transitionOrder({
  orderId,
  action,
  actorId = null,
  reason = null,
  req = null,
} = {}) {
  const spec = TRANSITIONS[action];
  if (!spec) fail("Unknown kitchen action.", 422, "KITCHEN_BAD_ACTION");

  return sequelize.transaction(async (transaction) => {
    const order = await PosOrder.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
      include: [{ model: PosOrderItem, as: "items" }],
    });
    if (!order) fail("Order not found.", 404, "KITCHEN_ORDER_NOT_FOUND");
    if (!["open", "paid"].includes(order.status)) {
      fail(`Order ${order.orderNo} is ${order.status}; the kitchen cannot process it.`, 409, "KITCHEN_ORDER_CLOSED");
    }
    if (order.kitchenStatus === "cancelled") {
      fail("This ticket was cancelled.", 409, "KITCHEN_TICKET_CANCELLED");
    }
    if (!spec.from.includes(order.kitchenStatus)) {
      fail(
        `Cannot ${action} a ticket that is ${order.kitchenStatus.replace("_", " ")}.`,
        409,
        "KITCHEN_BAD_TRANSITION"
      );
    }

    const previousStatus = order.kitchenStatus;
    const updates = { kitchenStatus: spec.to, [spec.stamp]: new Date() };
    await order.update(updates, { transaction });

    if (action === "ready") {
      await PosOrderItem.update(
        { kitchenStatus: "ready", kitchenReadyAt: new Date() },
        {
          where: { orderId: order.id, kitchenStatus: { [Op.in]: ["pending", "accepted", "preparing"] } },
          transaction,
        }
      );
    }
    if (action === "complete") {
      await PosOrderItem.update(
        { kitchenStatus: "completed" },
        { where: { orderId: order.id }, transaction }
      );
    }

    await recordAudit({
      userId: actorId,
      action: `kitchen.${action}`,
      module: "kitchen",
      entityType: "pos_order",
      entityId: order.id,
      description: `Kitchen ${action} on ${order.orderNo}` +
        (reason ? ` (${reason})` : ""),
      metadata: { orderNo: order.orderNo, from: previousStatus, to: spec.to },
      req,
      transaction,
    });

    return order;
  });
}

export async function cancelOrder({
  orderId,
  actorId = null,
  reason = null,
  req = null,
} = {}) {
  const text = String(reason || "").trim();
  if (text.length < 5) {
    fail("A cancellation reason of at least 5 characters is required.", 422, "KITCHEN_REASON_REQUIRED");
  }

  return sequelize.transaction(async (transaction) => {
    const order = await PosOrder.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) fail("Order not found.", 404, "KITCHEN_ORDER_NOT_FOUND");
    if (!KITCHEN_ACTIVE.includes(order.kitchenStatus)) {
      fail(
        `Only an active ticket can be cancelled (this one is ${order.kitchenStatus}).`,
        409,
        "KITCHEN_BAD_TRANSITION"
      );
    }

    const previousStatus = order.kitchenStatus;
    await order.update(
      {
        kitchenStatus: "cancelled",
        kitchenCancelledAt: new Date(),
        kitchenCancelledBy: actorId,
        kitchenCancelReason: text.slice(0, 255),
      },
      { transaction }
    );
    await PosOrderItem.update(
      { kitchenStatus: "cancelled" },
      { where: { orderId: order.id }, transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "kitchen.cancel",
      module: "kitchen",
      entityType: "pos_order",
      entityId: order.id,
      description: `Cancelled kitchen ticket ${order.orderNo}: ${text}`,
      metadata: { orderNo: order.orderNo, reason: text, previous: previousStatus },
      req,
      transaction,
    });

    return order;
  });
}

/** Marks one line ready; the ticket becomes ready when every line is ready. */
export async function markItemReady({
  orderId,
  itemId,
  actorId = null,
  req = null,
} = {}) {
  return sequelize.transaction(async (transaction) => {
    const order = await PosOrder.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) fail("Order not found.", 404, "KITCHEN_ORDER_NOT_FOUND");
    if (!KITCHEN_ACTIVE.includes(order.kitchenStatus)) {
      fail("This ticket is no longer active.", 409, "KITCHEN_BAD_TRANSITION");
    }

    const item = await PosOrderItem.findOne({
      where: { id: itemId, orderId: order.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!item) fail("Order line not found.", 404, "KITCHEN_ITEM_NOT_FOUND");
    if (["ready", "completed", "cancelled"].includes(item.kitchenStatus)) {
      fail("This line is already finished.", 409, "KITCHEN_ITEM_DONE");
    }

    await item.update(
      { kitchenStatus: "ready", kitchenReadyAt: new Date() },
      { transaction }
    );

    const remaining = await PosOrderItem.count({
      where: {
        orderId: order.id,
        kitchenStatus: { [Op.in]: ["pending", "accepted", "preparing"] },
      },
      transaction,
    });
    if (remaining === 0) {
      await order.update(
        { kitchenStatus: "ready", kitchenReadyAt: new Date() },
        { transaction }
      );
    }

    await recordAudit({
      userId: actorId,
      action: "kitchen.item_ready",
      module: "kitchen",
      entityType: "pos_order_item",
      entityId: item.id,
      description: `Marked ${item.itemName} ready on ${order.orderNo}`,
      metadata: { orderNo: order.orderNo, itemName: item.itemName, orderReady: remaining === 0 },
      req,
      transaction,
    });

    return { item, orderReady: remaining === 0 };
  });
}

/** Lightweight payload for POS/kitchen polling. */
export async function statusesForOrders(orderIds = []) {
  const ids = orderIds
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isInteger(value) && value > 0)
    .slice(0, 50);
  if (!ids.length) return [];

  const rows = await PosOrder.findAll({
    where: { id: { [Op.in]: ids } },
    attributes: [
      "id",
      "orderNo",
      "status",
      "kitchenStatus",
      "kitchenPriority",
      "kitchenAcceptedAt",
      "kitchenStartedAt",
      "kitchenReadyAt",
      "kitchenCompletedAt",
      "created_at",
    ],
    include: [{ model: User, as: "creator", attributes: ["id"], required: false }],
  });

  const now = new Date();
  return rows.map((row) => ({
    id: row.id,
    orderNo: row.orderNo,
    orderStatus: row.status,
    kitchenStatus: row.kitchenStatus,
    priority: row.kitchenPriority,
    elapsedMinutes: elapsedMinutes(row, now),
  }));
}

export default {
  listKitchenOrders,
  kitchenOrder,
  transitionOrder,
  cancelOrder,
  markItemReady,
  statusesForOrders,
  KITCHEN_STATUSES,
  KITCHEN_ACTIVE,
  KitchenError,
};
