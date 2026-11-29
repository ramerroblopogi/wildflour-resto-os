import { buildSort } from "../services/sorting.js";
import crypto from "node:crypto";
import { Op } from "sequelize";
import {
  sequelize,
  MenuItem,
  MenuCategory,
  PosOrder,
  PosOrderItem,
  Payment,
  PosShift,
  PosReceipt,
  PosRefund,
  Employee,
  Reservation,
  RestaurantTable,
} from "../models/index.js";
import {
  PosError,
  loadPosSettings,
  openShift,
  closeShift,
  getShiftSummary,
  createOrder,
  applyDiscount,
  decideDiscount,
  recordPayment,
  voidOrder,
  refundOrder,
  getOrderDetail,
  findOpenShift,
} from "../services/posService.js";
import { getSettings } from "../services/settingsService.js";
import { recordAudit } from "../services/auditService.js";
import { can } from "../middleware/auth.js";
import { manilaDate } from "../services/sequenceService.js";
import { round2 } from "../services/pricingService.js";

const ACTIVE_ORDER_STATUSES = ["open", "paid"];

/** UTC instants for the current Asia/Manila business day. */
function todayRange() {
  const start = new Date(`${manilaDate()}T00:00:00+08:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

function parseCart(raw) {
  if (!raw) throw new PosError("Add at least one menu item to the cart.", { code: "EMPTY_CART" });
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PosError("The cart could not be read. Remove the items and add them again.", {
      code: "INVALID_CART",
    });
  }
  if (!Array.isArray(parsed)) {
    throw new PosError("The cart could not be read.", { code: "INVALID_CART" });
  }
  return parsed;
}

function handlePosError(req, res, error, { redirect, fallbackMessage }) {
  if (error instanceof PosError) {
    req.flash("error_msg", error.message);
    return res.redirect(redirect);
  }
  throw error;
}

/** Shared data for the dashboard and the sell screen. */
async function posShellData(req) {
  const settings = await loadPosSettings();
  const shift = await findOpenShift({ terminal: settings.terminalId });
  const summary = shift ? await getShiftSummary(shift.id) : null;
  const isMyShift = Boolean(
    shift && req.user.employeeId && shift.employeeId === req.user.employeeId
  );
  return { settings, shift, summary, isMyShift };
}

export const index = async (req, res) => {
  const { settings, shift, summary, isMyShift } = await posShellData(req);
  const { start, end } = todayRange();

  const [orders, openOrders, paidToday, recentOrders, seatedReservations, menuCount] =
    await Promise.all([
      PosOrder.findAll({
        where: { status: "paid", completedAt: { [Op.between]: [start, end] } },
        attributes: ["id", "total", "taxAmount", "discountAmount"],
      }),
      PosOrder.count({ where: { status: "open" } }),
      PosOrder.sum("total", {
        where: { status: "paid", completedAt: { [Op.between]: [start, end] } },
      }),
      PosOrder.findAll({
        include: [
          { model: Employee, as: "cashier", attributes: ["firstName", "lastName"] },
          { model: RestaurantTable, as: "table", attributes: ["label"] },
        ],
        order: [["created_at", "DESC"]],
        limit: 8,
      }),
      Reservation.findAll({
        where: { status: "seated" },
        include: [
          {
            model: PosOrder,
            as: "posOrders",
            required: false,
            where: { status: { [Op.notIn]: ["voided", "refunded"] } },
            attributes: ["id", "orderNo"],
          },
        ],
        order: [["reservationTime", "ASC"]],
        limit: 20,
      }),
      MenuItem.count({ where: { isActive: true, isAvailable: true } }),
    ]);

  const readyReservations = seatedReservations
    .filter((reservation) => !(reservation.posOrders || []).length)
    .map((reservation) => ({
      id: reservation.id,
      code: reservation.code,
      guestName: reservation.guestName,
      partySize: reservation.partySize,
      tableId: reservation.tableId,
      reservationTime: reservation.reservationTime,
    }));

  const salesToday = round2(paidToday || 0);
  const vatToday = round2(orders.reduce((sum, order) => sum + Number(order.taxAmount || 0), 0));
  const discountsToday = round2(
    orders.reduce((sum, order) => sum + Number(order.discountAmount || 0), 0)
  );

  return res.render("pos/index", {
    title: "Point of sale",
    posSettings: settings,
    shift,
    summary,
    isMyShift,
    salesToday,
    vatToday,
    discountsToday,
    paidCount: orders.length,
    openOrders,
    recentOrders,
    readyReservations,
    menuCount,
    canCreate: can(req.user, "pos", "create"),
    canUpdate: can(req.user, "pos", "update"),
    canApprove: can(req.user, "pos", "delete"),
  });
};

export const newOrder = async (req, res) => {
  const { settings, shift, summary, isMyShift } = await posShellData(req);
  const [categories, menuItems, tables, seated] = await Promise.all([
    MenuCategory.findAll({ order: [["sortOrder", "ASC"], ["name", "ASC"]] }),
    MenuItem.findAll({
      where: { isActive: true, isAvailable: true },
      order: [["name", "ASC"]],
    }),
    RestaurantTable.findAll({
      where: { status: { [Op.ne]: "inactive" } },
      order: [["label", "ASC"]],
    }),
    Reservation.findAll({
      where: { status: "seated" },
      include: [
        {
          model: PosOrder,
          as: "posOrders",
          required: false,
          where: { status: { [Op.notIn]: ["voided", "refunded"] } },
          attributes: ["id"],
        },
      ],
      order: [["reservationTime", "ASC"]],
      limit: 50,
    }),
  ]);

  const grouped = categories.map((category) => ({
    id: category.id,
    name: category.name,
    items: menuItems.filter((item) => item.categoryId === category.id),
  }));
  const uncategorised = menuItems.filter((item) => !item.categoryId);

  return res.render("pos/new-order", {
    title: "New order",
    posSettings: settings,
    shift,
    summary,
    isMyShift,
    groups: grouped,
    uncategorised,
    menuItems,
    tables,
    /* Plain objects: the template must always render a non-empty option value,
       and Handlebars only reads own properties reliably. */
    seatedReservations: seated
      .filter((reservation) => !(reservation.posOrders || []).length)
      .map((reservation) => ({
        id: reservation.id,
        code: reservation.code,
        guestName: reservation.guestName,
        partySize: reservation.partySize,
        tableId: reservation.tableId,
      })),
    preselectedReservation: Number(req.query.reservation) || "",
    preselectedTable: Number(req.query.table) || "",
    /* Arriving from a reservation link starts in reserved mode so the booking,
       its guest and its table are already selected. */
    preselectedType:
      req.query.type === "takeaway"
        ? "takeaway"
        : Number(req.query.reservation)
          ? "reserved"
          : "walk_in",
    canApprove: can(req.user, "pos", "delete"),
  });
};

export const createOrderAction = async (req, res) => {
  try {
    const order = await createOrder({
      user: req.user,
      items: parseCart(req.body.items),
      orderType: req.body.order_type,
      tableId: req.body.table_id || null,
      /* The service ignores this for walk-in and takeaway orders. */
      reservationId: req.body.reservation_id || null,
      guestLabel: req.body.guest_label,
      notes: req.body.notes,
    });
    req.flash("success_msg", `Order ${order.orderNo} created.`);
    return res.redirect(`/pos/orders/${order.id}`);
  } catch (error) {
    return handlePosError(req, res, error, { redirect: "/pos/orders/new" });
  }
};

export const orders = async (req, res) => {
  const { start, end } = todayRange();
  const dateFilter = String(req.query.date || manilaDate());
  const from = new Date(`${dateFilter}T00:00:00+08:00`);
  const to = new Date(from.getTime() + 24 * 60 * 60 * 1000);
  const where = {};

  if (req.query.status && ["open", "paid", "voided", "refunded"].includes(req.query.status)) {
    where.status = req.query.status;
  }
  if (req.query.q) {
    const term = String(req.query.q).trim();
    where[Op.or] = [
      { orderNo: { [Op.like]: `%${term}%` } },
      { guestLabel: { [Op.like]: `%${term}%` } },
    ];
  } else {
    where.created_at = { [Op.between]: [from, to] };
  }

  const sort = buildSort({
    basePath: "/pos/orders",
    query: req.query,
    allowed: {
      orderNo: { order: (dir) => [["orderNo", dir.toUpperCase()]] },
      created: { order: (dir) => [["created_at", dir.toUpperCase()]] },
      type: { order: (dir) => [["orderType", dir.toUpperCase()]] },
      cashier: { order: (dir) => [["cashier", "lastName", dir.toUpperCase()]] },
      total: { order: (dir) => [["total", dir.toUpperCase()]] },
      status: { order: (dir) => [["status", dir.toUpperCase()]] },
      kitchen: { order: (dir) => [["kitchenStatus", dir.toUpperCase()]] },
    },
    defaultKey: "created",
    defaultDir: "desc",
  });

  const rows = await PosOrder.findAll({
    where,
    include: [
      { model: Employee, as: "cashier", attributes: ["firstName", "lastName"] },
      { model: RestaurantTable, as: "table", attributes: ["label"] },
      { model: PosReceipt, as: "receipt", attributes: ["receiptNo"] },
    ],
    order: sort.order,
    limit: 100,
  });

  return res.render("pos/orders", {
    title: "Order history",
    orders: rows,
    sort,
    filters: {
      q: req.query.q || "",
      status: req.query.status || "",
      date: dateFilter,
      today: manilaDate(),
    },
    todayStart: start,
    todayEnd: end,
    canCreate: can(req.user, "pos", "create"),
  });
};

export const orderShow = async (req, res) => {
  const order = await getOrderDetail(req.params.id);
  const settings = await loadPosSettings();
  const shift = await findOpenShift({ terminal: settings.terminalId });
  const recorded = (order.payments || []).filter((payment) => payment.status === "recorded");
  const paid = round2(recorded.reduce((sum, payment) => sum + Number(payment.amount), 0));
  const remaining = round2(Math.max(0, Number(order.total) - paid));
  const receiptFooter = await getSettings(["pos_receipt_footer"]);

  return res.render("pos/order", {
    title: order.orderNo,
    order,
    posSettings: settings,
    shift,
    paid,
    remaining,
    paymentRequestKey: crypto.randomUUID(),
    receiptFooter: receiptFooter.pos_receipt_footer || "",
    canUpdate: can(req.user, "pos", "update"),
    canApprove: can(req.user, "pos", "delete"),
    isMyShift: Boolean(shift && req.user.employeeId === shift.employeeId),
  });
};

export const applyDiscountAction = async (req, res) => {
  try {
    await applyDiscount({
      user: req.user,
      orderId: req.params.id,
      discountType: req.body.discount_type,
      reference: req.body.discount_reference,
      holderName: req.body.discount_holder_name,
    });
    req.flash(
      "success_msg",
      "Discount captured and submitted. An Admin must approve it before payment."
    );
    return res.redirect(`/pos/orders/${req.params.id}`);
  } catch (error) {
    return handlePosError(req, res, error, {
      redirect: `/pos/orders/${req.params.id}`,
    });
  }
};

export const decideDiscountAction = async (req, res) => {
  try {
    const decision = req.body.decision === "reject" ? "reject" : "approve";
    await decideDiscount({ user: req.user, orderId: req.params.id, decision });
    req.flash(
      "success_msg",
      decision === "approve"
        ? "Discount approved. The order can now be paid."
        : "Discount rejected and removed from the order."
    );
    return res.redirect(`/pos/orders/${req.params.id}`);
  } catch (error) {
    return handlePosError(req, res, error, {
      redirect: `/pos/orders/${req.params.id}`,
    });
  }
};

export const paymentAction = async (req, res) => {
  try {
    const result = await recordPayment({
      user: req.user,
      orderId: req.params.id,
      method: req.body.method,
      amount: req.body.amount,
      tendered: req.body.tendered,
      referenceNo: req.body.reference_no,
      requestKey: req.body.request_key,
      notes: req.body.notes,
    });

    if (result.duplicate) {
      req.flash("error_msg", "That payment was already recorded; nothing was added twice.");
    } else if (result.receipt) {
      req.flash(
        "success_msg",
        `Payment recorded. Receipt ${result.receipt.receiptNo} issued${
          result.changeDue ? ` · change ₱${round2(result.changeDue).toFixed(2)}` : ""
        }.`
      );
    } else {
      req.flash(
        "success_msg",
        `Partial payment recorded. ₱${round2(result.remaining).toFixed(2)} still due.`
      );
    }
    return res.redirect(`/pos/orders/${req.params.id}`);
  } catch (error) {
    return handlePosError(req, res, error, {
      redirect: `/pos/orders/${req.params.id}`,
    });
  }
};

export const voidAction = async (req, res) => {
  try {
    await voidOrder({ user: req.user, orderId: req.params.id, reason: req.body.reason });
    req.flash("success_msg", "Order voided. The reservation and item history were kept.");
    return res.redirect(`/pos/orders/${req.params.id}`);
  } catch (error) {
    return handlePosError(req, res, error, {
      redirect: `/pos/orders/${req.params.id}`,
    });
  }
};

export const refundAction = async (req, res) => {
  try {
    const result = await refundOrder({
      user: req.user,
      orderId: req.params.id,
      reason: req.body.reason,
      method: req.body.method,
    });
    req.flash(
      "success_msg",
      `Refund ${result.refund.refundNo} processed for ₱${round2(result.amount).toFixed(2)}.`
    );
    return res.redirect(`/pos/orders/${req.params.id}`);
  } catch (error) {
    return handlePosError(req, res, error, {
      redirect: `/pos/orders/${req.params.id}`,
    });
  }
};

const RECEIPT_PAPERS = new Set(["58", "80", "a4"]);

function parseReceiptLines(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Printable receipt. The page is a pure read of the immutable snapshot written
 * when the payment was committed: nothing here recalculates money, records a
 * payment, deducts stock or changes the order status.
 */
export const receipt = async (req, res) => {
  const orderId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(orderId) || orderId < 1) {
    req.flash("error_msg", "That receipt link is not valid.");
    return res.redirect("/pos/orders");
  }

  let order;
  try {
    order = await getOrderDetail(orderId);
  } catch (error) {
    if (error?.code === "ORDER_NOT_FOUND") {
      req.flash("error_msg", "That order could not be found, so its receipt cannot be printed.");
      return res.redirect("/pos/orders");
    }
    throw error;
  }

  const receiptRow = await PosReceipt.findOne({ where: { orderId: order.id } });
  if (!receiptRow) {
    req.flash(
      "error_msg",
      "This order does not have a receipt yet. A receipt is issued once the order is paid in full."
    );
    return res.redirect(`/pos/orders/${order.id}`);
  }

  const settings = await getSettings([
    "pos_receipt_footer",
    "restaurant_address",
    "restaurant_phone",
  ]);

  const paper = RECEIPT_PAPERS.has(String(req.query.paper)) ? String(req.query.paper) : "a4";
  const autoPrint = String(req.query.print) === "1";
  const reprint = String(req.query.reprint) === "1";

  const receiptLines = parseReceiptLines(receiptRow.lines);
  const receiptPayments = parseReceiptLines(receiptRow.payments);

  try {
    await recordAudit({
      userId: req.user?.id ?? null,
      action: reprint ? "pos.receipt_reprinted" : "pos.receipt_viewed",
      module: "pos",
      entityType: "pos_receipt",
      entityId: receiptRow.id,
      description: `${reprint ? "Reprinted" : "Viewed"} receipt ${receiptRow.receiptNo} for ${order.orderNo}`,
      metadata: { receiptNo: receiptRow.receiptNo, orderNo: order.orderNo, paper, autoPrint },
      req,
    });
  } catch {
    // Auditing must never block a reprint.
  }

  return res.render("pos/receipt", {
    title: `Receipt ${receiptRow.receiptNo}`,
    receipt: receiptRow,
    receiptLines,
    receiptPayments,
    order,
    paper,
    autoPrint,
    reprint,
    receiptFooter: settings.pos_receipt_footer || "",
    restaurantAddress: settings.restaurant_address || "",
    restaurantPhone: settings.restaurant_phone || "",
  });
};

export const shifts = async (req, res) => {
  const settings = await loadPosSettings();
  const open = await findOpenShift({ terminal: settings.terminalId });
  const openSummary = open ? await getShiftSummary(open.id) : null;
  const history = await PosShift.findAll({
    include: [
      { model: Employee, as: "employee", attributes: ["firstName", "lastName", "employeeNo"] },
    ],
    order: [["openedAt", "DESC"]],
    limit: 50,
  });

  return res.render("pos/shifts", {
    title: "Cashier shifts",
    terminal: settings.terminalId,
    openShift: open,
    openSummary,
    history,
    canUpdate: can(req.user, "pos", "update"),
  });
};

export const openShiftAction = async (req, res) => {
  try {
    const shift = await openShift({
      user: req.user,
      openingFloat: req.body.opening_float,
      notes: req.body.notes,
    });
    req.flash(
      "success_msg",
      `Shift opened on ${shift.terminal} with an opening float of ₱${round2(shift.openingFloat).toFixed(2)}.`
    );
    return res.redirect("/pos");
  } catch (error) {
    return handlePosError(req, res, error, { redirect: "/pos/shifts" });
  }
};

export const closeShiftAction = async (req, res) => {
  const shift = await PosShift.findByPk(req.params.id);
  if (!shift) {
    req.flash("error_msg", "Shift not found.");
    return res.redirect("/pos/shifts");
  }
  if (shift.employeeId !== req.user.employeeId && !can(req.user, "pos", "delete")) {
    req.flash("error_msg", "Only the cashier who opened this shift or an Admin can close it.");
    return res.redirect("/pos/shifts");
  }

  try {
    const result = await closeShift({
      user: req.user,
      shiftId: shift.id,
      closingCash: req.body.closing_cash,
      notes: req.body.notes,
    });
    req.flash(
      "success_msg",
      `Shift closed. Expected ₱${result.summary.expectedCash.toFixed(2)}, counted ₱${result.closingCash.toFixed(2)}, variance ₱${result.variance.toFixed(2)}.`
    );
    return res.redirect("/pos/shifts");
  } catch (error) {
    return handlePosError(req, res, error, { redirect: "/pos/shifts" });
  }
};

export default {
  index,
  newOrder,
  createOrderAction,
  orders,
  orderShow,
  applyDiscountAction,
  decideDiscountAction,
  paymentAction,
  voidAction,
  refundAction,
  receipt,
  shifts,
  openShiftAction,
  closeShiftAction,
};
