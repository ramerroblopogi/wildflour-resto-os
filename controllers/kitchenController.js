import { can } from "../middleware/auth.js";
import { buildSort } from "../services/sorting.js";
import {
  cancelOrder,
  KitchenError,
  KITCHEN_STATUSES,
  listKitchenOrders,
  markItemReady,
  statusesForOrders,
  transitionOrder,
} from "../services/kitchenService.js";
import { paginationLinks } from "./hrHelpers.js";

function flags(user) {
  return {
    canUpdate: can(user, "kitchen", "update"),
    canCancel: can(user, "kitchen", "delete") || can(user, "kitchen", "update"),
    canViewPos: can(user, "pos", "view"),
  };
}

const SORTABLE = {
  orderNo: { order: (dir) => [["orderNo", dir.toUpperCase()]] },
  time: { order: (dir) => [["created_at", dir.toUpperCase()]] },
  status: { order: (dir) => [["kitchenStatus", dir.toUpperCase()]] },
  priority: { order: (dir) => [["kitchenPriority", dir.toUpperCase()]] },
  elapsed: { order: (dir) => [["created_at", dir === "asc" ? "ASC" : "DESC"]] },
};

function failure(req, res, error, redirect) {
  if (error instanceof KitchenError) {
    req.flash("error_msg", error.message);
    return res.redirect(redirect);
  }
  throw error;
}

export const index = async (req, res) => {
  const scope = req.query.scope === "history" ? "history" : "active";
  const sort = buildSort({
    basePath: scope === "history" ? "/kitchen/history" : "/kitchen",
    query: req.query,
    allowed: SORTABLE,
    defaultKey: "time",
    defaultDir: "asc",
  });
  const status = KITCHEN_STATUSES.includes(req.query.status) ? req.query.status : "";
  const list = await listKitchenOrders({
    scope,
    status,
    search: req.query.q || "",
    order: sort.order,
    page: req.query.page || 1,
  });

  return res.render("kitchen/index", {
    title: scope === "history" ? "Kitchen history" : "Kitchen display",
    ...flags(req.user),
    scope,
    orders: list.rows,
    total: list.total,
    filters: { q: req.query.q || "", status },
    statuses: scope === "history" ? ["completed", "cancelled"] : KITCHEN_STATUSES,
    sort,
    pagination: paginationLinks({
      basePath: scope === "history" ? "/kitchen/history" : "/kitchen",
      query: req.query,
      page: list.page,
      pageCount: list.pageCount,
    }),
  });
};

export const history = async (req, res, next) => {
  req.query = { ...req.query, scope: "history" };
  return index(req, res, next);
};

export const transitionAction = async (req, res) => {
  const action = req.params.action;
  try {
    await transitionOrder({
      orderId: req.params.id,
      action,
      actorId: req.user.id,
      req,
    });
    req.flash("success_msg", `Ticket marked ${action === "complete" ? "completed" : action}.`);
  } catch (error) {
    return failure(req, res, error, req.get("referer") || "/kitchen");
  }
  return res.redirect(req.get("referer") || "/kitchen");
};

export const cancelAction = async (req, res) => {
  try {
    await cancelOrder({
      orderId: req.params.id,
      actorId: req.user.id,
      reason: req.body.reason,
      req,
    });
    req.flash("success_msg", "Kitchen ticket cancelled.");
  } catch (error) {
    return failure(req, res, error, req.get("referer") || "/kitchen");
  }
  return res.redirect(req.get("referer") || "/kitchen");
};

export const itemReadyAction = async (req, res) => {
  try {
    const result = await markItemReady({
      orderId: req.params.id,
      itemId: req.params.itemId,
      actorId: req.user.id,
      req,
    });
    req.flash(
      "success_msg",
      result.orderReady ? "All items ready — ticket is ready." : "Item marked ready."
    );
  } catch (error) {
    return failure(req, res, error, req.get("referer") || "/kitchen");
  }
  return res.redirect(req.get("referer") || "/kitchen");
};

/** JSON for POS/kitchen polling; no HTML, no PII beyond the order number. */
export const statuses = async (req, res) => {
  const ids = String(req.query.ids || "")
    .split(",")
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isInteger(value) && value > 0);
  const rows = await statusesForOrders(ids);
  res.setHeader("Cache-Control", "no-store");
  return res.json({ orders: rows, checkedAt: new Date().toISOString() });
};

export default {
  index,
  history,
  transitionAction,
  cancelAction,
  itemReadyAction,
  statuses,
};
