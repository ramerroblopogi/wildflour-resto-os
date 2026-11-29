import { Op, QueryTypes } from "sequelize";
import {
  sequelize,
  InventoryItem,
  InventoryCategory,
  Supplier,
  Recipe,
  StockMovement,
  MenuItem,
  PosOrder,
  PosOrderItem,
  User,
} from "../models/index.js";
import { recordAudit } from "./auditService.js";
import { getSettings, parseNumber } from "./settingsService.js";
import { round2 } from "./pricingService.js";
import { localDate } from "./hrTime.js";

export const ITEM_UNITS = ["g", "kg", "ml", "l", "pc", "pack", "bottle", "slice"];
export const MOVEMENT_TYPES = ["receive", "issue", "adjustment", "waste"];

/** Business-rule failure for the inventory module. */
export class InventoryError extends Error {
  constructor(message, { status = 400, code = "INVENTORY_ERROR", details = null } = {}) {
    super(message);
    this.name = "InventoryError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function q3(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 1000) / 1000;
}

function assertQuantity(value, label, { allowNegative = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) {
    throw new InventoryError(`${label} must be a non-zero number.`, {
      code: "INVALID_QUANTITY",
    });
  }
  if (!allowNegative && number < 0) {
    throw new InventoryError(`${label} must be positive.`, {
      code: "INVALID_QUANTITY",
    });
  }
  if (Math.abs(number) > 1000000) {
    throw new InventoryError(`${label} is too large.`, { code: "INVALID_QUANTITY" });
  }
  return q3(number);
}

function requireText(value, label, min = 3, max = 255) {
  const text = String(value || "").trim();
  if (text.length < min) {
    throw new InventoryError(`${label} must be at least ${min} characters.`, {
      code: "REASON_REQUIRED",
    });
  }
  return text.slice(0, max);
}

async function allowNegative() {
  const values = await getSettings(["inventory_allow_negative"]);
  return ["1", "true", "yes", "on"].includes(
    String(values.inventory_allow_negative || "").toLowerCase()
  );
}

export async function listCategories() {
  return InventoryCategory.findAll({
    include: [
      {
        model: InventoryItem,
        as: "items",
        attributes: ["id"],
        required: false,
      },
    ],
    order: [["name", "ASC"]],
  });
}

export async function createCategory({ name, description, user, req }) {
  const label = String(name || "").trim();
  if (label.length < 2 || label.length > 80) {
    throw new InventoryError("Category name must be 2–80 characters.", {
      code: "INVALID_CATEGORY",
    });
  }
  const existing = await InventoryCategory.findOne({ where: { name: label } });
  if (existing) {
    throw new InventoryError("That category already exists.", { code: "DUPLICATE_CATEGORY" });
  }
  const category = await InventoryCategory.create({
    name: label,
    description: description ? String(description).trim().slice(0, 255) : null,
  });
  await recordAudit({
    userId: user?.id,
    action: "inventory.category.create",
    module: "inventory",
    entityType: "inventory_category",
    entityId: category.id,
    description: `Created category ${category.name}`,
    req,
  });
  return category;
}

export async function listItems({
  q: search = "",
  categoryId = null,
  status = "",
  page = 1,
  pageSize = 25,
  order = null,
} = {}) {
  const where = {};
  if (search) {
    where[Op.or] = [
      { name: { [Op.like]: `%${String(search).trim()}%` } },
      { sku: { [Op.like]: `%${String(search).trim()}%` } },
    ];
  }
  if (categoryId) where.categoryId = categoryId;
  if (status === "active") where.isActive = true;
  if (status === "inactive") where.isActive = false;
  if (status === "low") {
    where.isActive = true;
    where[Op.and] = [
      sequelize.where(
        sequelize.col("quantity_on_hand"),
        Op.lte,
        sequelize.col("reorder_threshold")
      ),
    ];
  }
  if (status === "out") {
    where.isActive = true;
    where.quantityOnHand = { [Op.lte]: 0 };
  }
  if (status === "expiring") {
    where.isActive = true;
    where.expiresAt = { [Op.ne]: null };
  }

  const safePage = Math.max(1, Number(page) || 1);
  const limit = Math.min(100, Math.max(5, Number(pageSize) || 25));
  const { rows, count } = await InventoryItem.findAndCountAll({
    where,
    include: [
      { model: InventoryCategory, as: "category", attributes: ["id", "name"] },
      { model: Supplier, as: "supplier", attributes: ["id", "name"] },
    ],
    order:
      order && order.length
        ? [...order, ["id", "ASC"]]
        : [
            ["is_active", "DESC"],
            ["name", "ASC"],
          ],
    limit,
    offset: (safePage - 1) * limit,
  });

  const filtered =
    status === "expiring"
      ? rows.filter(
          (row) =>
            row.expiresAt &&
            new Date(`${row.expiresAt}T00:00:00+08:00`).getTime() <=
              Date.now() + 7 * 24 * 60 * 60 * 1000
        )
      : rows;

  return {
    rows: filtered,
    total: status === "expiring" ? filtered.length : count,
    page: safePage,
    pageCount: Math.max(1, Math.ceil((status === "expiring" ? filtered.length : count) / limit)),
    pageSize: limit,
  };
}

export async function getItem(id) {
  const item = await InventoryItem.findByPk(id, {
    include: [
      { model: InventoryCategory, as: "category", attributes: ["id", "name"] },
      { model: Supplier, as: "supplier", attributes: ["id", "name"] },
      {
        model: Recipe,
        as: "recipeLines",
        include: [{ model: MenuItem, as: "menuItem", attributes: ["id", "name", "sku"] }],
      },
    ],
  });
  if (!item) throw new InventoryError("Inventory item not found.", { status: 404 });
  return item;
}

export async function itemOptions() {
  const [items, categories, suppliers] = await Promise.all([
    InventoryItem.findAll({
      where: { isActive: true },
      attributes: ["id", "name", "sku", "unit", "quantityOnHand"],
      order: [["name", "ASC"]],
    }),
    InventoryCategory.findAll({ order: [["name", "ASC"]] }),
    Supplier.findAll({ where: { isActive: true }, order: [["name", "ASC"]] }),
  ]);
  return { items, categories, suppliers };
}

export async function createItem({ input = {}, user, req }) {
  const name = String(input.name || "").trim();
  const sku = String(input.sku || "").trim().toUpperCase();
  if (name.length < 2) {
    throw new InventoryError("Item name is required.", { code: "INVALID_NAME" });
  }
  if (sku.length < 2 || sku.length > 40) {
    throw new InventoryError("SKU must be 2–40 characters.", { code: "INVALID_SKU" });
  }
  if (!ITEM_UNITS.includes(input.unit)) {
    throw new InventoryError("Choose a valid unit.", { code: "INVALID_UNIT" });
  }
  const duplicate = await InventoryItem.findOne({ where: { sku } });
  if (duplicate) {
    throw new InventoryError("That SKU is already used by another item.", {
      code: "DUPLICATE_SKU",
    });
  }
  const opening = q3(Number(input.quantityOnHand || 0));
  if (opening < 0) {
    throw new InventoryError("Opening stock cannot be negative.", {
      code: "INVALID_QUANTITY",
    });
  }

  const item = await sequelize.transaction(async (transaction) => {
    const created = await InventoryItem.create(
      {
        sku,
        name,
        unit: input.unit,
        quantityOnHand: opening,
        reorderThreshold: q3(Math.max(0, Number(input.reorderThreshold || 0))),
        unitCost: q3(Math.max(0, Number(input.unitCost || 0))),
        categoryId: input.categoryId || null,
        supplierId: input.supplierId || null,
        storageArea: input.storageArea ? String(input.storageArea).slice(0, 60) : null,
        expiresAt: input.expiresAt || null,
        notes: input.notes ? String(input.notes).slice(0, 400) : null,
        isActive: true,
        isSampleData: false,
      },
      { transaction }
    );

    if (opening > 0) {
      await StockMovement.create(
        {
          inventoryItemId: created.id,
          type: "receive",
          quantityDelta: opening,
          balanceAfter: opening,
          unitCost: created.unitCost,
          supplierId: created.supplierId,
          referenceType: "opening_balance",
          referenceId: created.id,
          notes: "Opening stock recorded when the item was created.",
          userId: user?.id,
        },
        { transaction }
      );
    }
    return created;
  });

  await recordAudit({
    userId: user?.id,
    action: "inventory.item.create",
    module: "inventory",
    entityType: "inventory_item",
    entityId: item.id,
    description: `Created inventory item ${item.sku} · ${item.name}`,
    metadata: { sku: item.sku, unit: item.unit, opening },
    req,
  });
  return item;
}

export async function updateItem({ id, input = {}, user, req }) {
  const item = await InventoryItem.findByPk(id);
  if (!item) throw new InventoryError("Inventory item not found.", { status: 404 });

  const name = String(input.name || "").trim();
  if (name.length < 2) {
    throw new InventoryError("Item name is required.", { code: "INVALID_NAME" });
  }
  if (!ITEM_UNITS.includes(input.unit)) {
    throw new InventoryError("Choose a valid unit.", { code: "INVALID_UNIT" });
  }
  if (input.unit !== item.unit) {
    const used = await Recipe.count({ where: { inventoryItemId: item.id } });
    if (used > 0) {
      throw new InventoryError(
        "This item is used in recipes, so its unit cannot be changed. Create a new item instead.",
        { code: "UNIT_IN_USE" }
      );
    }
  }

  await item.update({
    name,
    unit: input.unit,
    reorderThreshold: q3(Math.max(0, Number(input.reorderThreshold || 0))),
    unitCost: q3(Math.max(0, Number(input.unitCost || 0))),
    categoryId: input.categoryId || null,
    supplierId: input.supplierId || null,
    storageArea: input.storageArea ? String(input.storageArea).slice(0, 60) : null,
    expiresAt: input.expiresAt || null,
    notes: input.notes ? String(input.notes).slice(0, 400) : null,
  });

  await recordAudit({
    userId: user?.id,
    action: "inventory.item.update",
    module: "inventory",
    entityType: "inventory_item",
    entityId: item.id,
    description: `Updated inventory item ${item.sku}`,
    req,
  });
  return item;
}

export async function setItemActive({ id, active, user, req }) {
  const item = await InventoryItem.findByPk(id);
  if (!item) throw new InventoryError("Inventory item not found.", { status: 404 });
  await item.update({ isActive: Boolean(active) });
  await recordAudit({
    userId: user?.id,
    action: active ? "inventory.item.activate" : "inventory.item.deactivate",
    module: "inventory",
    entityType: "inventory_item",
    entityId: item.id,
    description: `${active ? "Activated" : "Deactivated"} inventory item ${item.sku}`,
    req,
  });
  return item;
}

/**
 * Records one stock movement and updates the item balance in the same
 * transaction. The ledger row is append-only.
 */
export async function recordMovement({
  id,
  type,
  quantity,
  reason = null,
  unitCost = null,
  supplierId = null,
  referenceNo = null,
  user,
  req,
}) {
  if (!MOVEMENT_TYPES.includes(type)) {
    throw new InventoryError("Choose a valid stock movement type.", {
      code: "INVALID_TYPE",
    });
  }
  const isAdjustment = type === "adjustment";
  const amount = assertQuantity(quantity, "Quantity", { allowNegative: isAdjustment });
  if (["issue", "waste", "adjustment"].includes(type)) {
    requireText(reason, "A reason", 3);
  }

  const result = await sequelize.transaction(async (transaction) => {
    const item = await InventoryItem.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!item) throw new InventoryError("Inventory item not found.", { status: 404 });
    if (!item.isActive) {
      throw new InventoryError("This item is inactive and cannot receive stock.", {
        status: 409,
        code: "ITEM_INACTIVE",
      });
    }

    const delta =
      type === "receive"
        ? Math.abs(amount)
        : isAdjustment
          ? amount
          : -Math.abs(amount);
    const balance = q3(Number(item.quantityOnHand) + delta);
    if (balance < 0 && !(await allowNegative())) {
      throw new InventoryError(
        `Not enough ${item.name}: only ${q3(item.quantityOnHand)} ${item.unit} on hand.`,
        { status: 409, code: "INSUFFICIENT_STOCK" }
      );
    }

    const movement = await StockMovement.create(
      {
        inventoryItemId: item.id,
        type,
        quantityDelta: delta,
        balanceAfter: balance,
        unitCost: unitCost === null || unitCost === "" ? null : q3(unitCost),
        supplierId: type === "receive" ? supplierId || item.supplierId || null : null,
        referenceType: "manual",
        referenceId: null,
        notes: [reason, referenceNo ? `Ref: ${referenceNo}` : null]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 400) || null,
        userId: user?.id,
      },
      { transaction }
    );

    const updates = { quantityOnHand: balance };
    if (type === "receive" && unitCost !== null && unitCost !== "") {
      updates.unitCost = q3(unitCost);
    }
    await item.update(updates, { transaction });

    return { item, movement, balance };
  });

  await recordAudit({
    userId: user?.id,
    action: `inventory.stock.${type}`,
    module: "inventory",
    entityType: "stock_movement",
    entityId: result.movement.id,
    description: `${type} ${amount > 0 ? "+" : ""}${amount} ${result.item.unit} ${result.item.name}${
      reason ? `: ${reason}` : ""
    }`,
    metadata: {
      sku: result.item.sku,
      delta: result.movement.quantityDelta,
      balance: result.balance,
      referenceNo,
    },
    req,
  });
  return result;
}

export async function listMovements({
  itemId = null,
  type = "",
  from = null,
  to = null,
  limit = 100,
} = {}) {
  const where = {};
  if (itemId) where.inventoryItemId = itemId;
  if (MOVEMENT_TYPES.includes(type) || ["sale", "restore", "count"].includes(type)) {
    where.type = type;
  }
  if (from || to) {
    where.created_at = {};
    if (from) where.created_at[Op.gte] = new Date(`${from}T00:00:00+08:00`);
    if (to) {
      const end = new Date(`${to}T00:00:00+08:00`);
      end.setDate(end.getDate() + 1);
      where.created_at[Op.lt] = end;
    }
  }

  return StockMovement.findAll({
    where,
    include: [
      {
        model: InventoryItem,
        as: "item",
        attributes: ["id", "name", "sku", "unit"],
      },
      { model: User, as: "user", attributes: ["id", "name"] },
      { model: Supplier, as: "supplier", attributes: ["id", "name"] },
    ],
    order: [["id", "DESC"]],
    limit: Math.min(500, Math.max(10, Number(limit) || 100)),
  });
}

/* ── Recipes ──────────────────────────────────────────────────────────────── */

export async function recipeOverview() {
  const [menuItems, inventoryItems] = await Promise.all([
    MenuItem.findAll({
      where: { isActive: true },
      include: [
        {
          model: Recipe,
          as: "recipeLines",
          include: [
            {
              model: InventoryItem,
              as: "inventoryItem",
              attributes: ["id", "name", "sku", "unit", "quantityOnHand"],
            },
          ],
        },
      ],
      order: [["name", "ASC"]],
    }),
    InventoryItem.findAll({
      where: { isActive: true },
      attributes: ["id", "name", "sku", "unit"],
      order: [["name", "ASC"]],
    }),
  ]);
  return {
    menuItems,
    inventoryItems,
    missing: menuItems.filter((item) => !(item.recipeLines || []).length),
  };
}

export async function saveRecipe({ menuItemId, lines = [], user, req }) {
  const menuItem = await MenuItem.findByPk(menuItemId);
  if (!menuItem) throw new InventoryError("Menu item not found.", { status: 404 });

  const merged = new Map();
  for (const line of lines) {
    const inventoryItemId = Number(line.inventoryItemId ?? line.inventory_item_id);
    const quantity = q3(Number(line.quantity));
    if (!inventoryItemId && !quantity) continue;
    if (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0) {
      throw new InventoryError("Choose an ingredient for every recipe line.", {
        code: "INVALID_INGREDIENT",
      });
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new InventoryError("Every recipe quantity must be greater than zero.", {
        code: "INVALID_QUANTITY",
      });
    }
    merged.set(inventoryItemId, q3((merged.get(inventoryItemId) || 0) + quantity));
  }

  const ids = [...merged.keys()];
  if (ids.length) {
    const found = await InventoryItem.findAll({ where: { id: { [Op.in]: ids } } });
    if (found.length !== ids.length) {
      throw new InventoryError("One of the chosen ingredients no longer exists.", {
        status: 409,
        code: "INGREDIENT_MISSING",
      });
    }
  }

  // Provenance for an in-app edit (migration 008 columns). A recipe typed into
  // the app is a recorded internal entry, not a verified recipe card, so it is
  // stamped NEEDS_VERIFICATION with the acting account named as the recorder.
  // Without this, every save wiped the trail and the importer saw blank rows.
  const actorName = String(user?.name || "System").slice(0, 120);
  const actorEmail = String(user?.email || "unknown account").slice(0, 160);
  const recordedOn = localDate();
  const provenance = {
    sourceUrl: null,
    sourceClassification: "NEEDS_VERIFICATION",
    sourceDocumentRef: `In-app recipe edit by ${actorName} <${actorEmail}> for ${
      menuItem.sku || menuItem.name
    }`.slice(0, 255),
    verifiedBy: actorName,
    dateRecorded: recordedOn,
    verificationStatus: "NEEDS_VERIFICATION",
    approvedBy: actorName,
  };

  await sequelize.transaction(async (transaction) => {
    await Recipe.destroy({ where: { menuItemId }, transaction });
    if (ids.length) {
      await Recipe.bulkCreate(
        ids.map((inventoryItemId) => ({
          menuItemId,
          inventoryItemId,
          quantity: merged.get(inventoryItemId),
          ...provenance,
        })),
        { transaction, validate: true }
      );
    }
  });

  await recordAudit({
    userId: user?.id,
    action: "inventory.recipe.save",
    module: "inventory",
    entityType: "menu_item",
    entityId: menuItemId,
    description: `Saved recipe for ${menuItem.name} (${ids.length} ingredient(s))`,
    metadata: { menuItemId, ingredients: ids.length },
    req,
  });
  return recipeOverview();
}

/* ── POS integration ──────────────────────────────────────────────────────── */

/**
 * Deducts ingredient quantities for a paid order exactly once.
 *
 * The caller holds a FOR UPDATE lock on the order row inside the payment
 * transaction. `stock_deducted_at` is the idempotency marker; stock rows are
 * locked in id order to avoid deadlocks between concurrent payments.
 */
export async function postSaleConsumption({ orderId, user, transaction }) {
  const order = await PosOrder.findByPk(orderId, {
    include: [{ model: PosOrderItem, as: "items" }],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!order) throw new InventoryError("Order not found.", { status: 404 });
  if (order.stockDeductedAt) return { alreadyPosted: true, lines: 0 };
  if (order.status !== "paid") {
    throw new InventoryError("Stock is deducted only after an order is paid.", {
      status: 409,
      code: "ORDER_NOT_PAID",
    });
  }

  const orderLines = order.items || [];
  const menuItemIds = [...new Set(orderLines.map((line) => line.menuItemId))];
  const recipes = menuItemIds.length
    ? await Recipe.findAll({
        where: { menuItemId: { [Op.in]: menuItemIds } },
        include: [{ model: InventoryItem, as: "inventoryItem" }],
        transaction,
      })
    : [];

  const required = new Map();
  for (const recipe of recipes) {
    if (!recipe.inventoryItem) continue;
    const key = recipe.inventoryItemId;
    required.set(key, q3((required.get(key) || 0) + Number(recipe.quantity)));
  }

  const quantities = new Map();
  for (const line of orderLines) {
    const lines = recipes.filter((recipe) => recipe.menuItemId === line.menuItemId);
    for (const recipe of lines) {
      const key = recipe.inventoryItemId;
      quantities.set(
        key,
        q3((quantities.get(key) || 0) + Number(recipe.quantity) * Number(line.quantity))
      );
    }
  }

  const recipeMenuIds = new Set(recipes.map((recipe) => recipe.menuItemId));
  const missingRecipe = menuItemIds.some((id) => !recipeMenuIds.has(id));
  const itemIds = [...quantities.keys()].sort((a, b) => a - b);

  if (!itemIds.length) {
    await order.update(
      { stockDeductedAt: new Date(), stockFlag: missingRecipe ? "missing_recipe" : "none" },
      { transaction }
    );
    return { alreadyPosted: false, lines: 0, missingRecipe };
  }

  const items = await InventoryItem.findAll({
    where: { id: { [Op.in]: itemIds } },
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const byId = new Map(items.map((item) => [item.id, item]));

  const negativesAllowed = await allowNegative();
  const shortages = [];
  for (const inventoryItemId of itemIds) {
    const item = byId.get(inventoryItemId);
    if (!item) continue;
    const needed = quantities.get(inventoryItemId);
    const balance = q3(Number(item.quantityOnHand) - needed);
    if (balance < 0 && !negativesAllowed) {
      shortages.push(
        `${item.name}: need ${needed} ${item.unit}, ${q3(item.quantityOnHand)} on hand`
      );
    }
  }
  if (shortages.length) {
    throw new InventoryError(
      `Not enough stock to complete this sale — ${shortages.join("; ")}. Receive stock before taking payment, or ask an administrator to enable negative stock.`,
      { status: 409, code: "INSUFFICIENT_STOCK", details: { shortages } }
    );
  }

  const now = new Date();
  let lineCount = 0;
  for (const inventoryItemId of itemIds) {
    const item = byId.get(inventoryItemId);
    if (!item) continue;
    const needed = quantities.get(inventoryItemId);
    const balance = q3(Number(item.quantityOnHand) - needed);
    await StockMovement.create(
      {
        inventoryItemId,
        type: "sale",
        quantityDelta: -needed,
        balanceAfter: balance,
        unitCost: item.unitCost,
        referenceType: "pos_order",
        referenceId: order.id,
        notes: `Consumed by ${order.orderNo}`,
        userId: user?.id,
      },
      { transaction }
    );
    await item.update({ quantityOnHand: balance }, { transaction });
    lineCount += 1;
  }

  await order.update(
    {
      stockDeductedAt: now,
      stockFlag: missingRecipe ? "missing_recipe" : "none",
    },
    { transaction }
  );

  await recordAudit({
    userId: user?.id,
    action: "inventory.sale.deduct",
    module: "inventory",
    entityType: "pos_order",
    entityId: order.id,
    description: `Deducted ${lineCount} ingredient(s) for ${order.orderNo}`,
    metadata: {
      orderNo: order.orderNo,
      lines: lineCount,
      missingRecipe,
      shortages: [],
    },
    transaction,
  });

  return { alreadyPosted: false, lines: lineCount, missingRecipe, quantity: required };
}

/** Restores stock for a refund exactly once, as positive reversal movements. */
export async function restoreSaleConsumption({ orderId, user, transaction }) {
  const order = await PosOrder.findByPk(orderId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!order) throw new InventoryError("Order not found.", { status: 404 });
  if (!order.stockDeductedAt || order.stockRestoredAt) {
    return { alreadyRestored: true, lines: 0 };
  }

  const saleMovements = await StockMovement.findAll({
    where: {
      type: "sale",
      referenceType: "pos_order",
      referenceId: order.id,
    },
    order: [["inventoryItemId", "ASC"]],
    transaction,
  });
  if (!saleMovements.length) {
    await order.update({ stockRestoredAt: new Date() }, { transaction });
    return { alreadyRestored: false, lines: 0 };
  }

  const itemIds = saleMovements.map((movement) => movement.inventoryItemId);
  const items = await InventoryItem.findAll({
    where: { id: { [Op.in]: itemIds } },
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const byId = new Map(items.map((item) => [item.id, item]));

  let lineCount = 0;
  for (const movement of saleMovements) {
    const item = byId.get(movement.inventoryItemId);
    if (!item) continue;
    const returned = Math.abs(Number(movement.quantityDelta));
    const balance = q3(Number(item.quantityOnHand) + returned);
    await StockMovement.create(
      {
        inventoryItemId: item.id,
        type: "restore",
        quantityDelta: returned,
        balanceAfter: balance,
        unitCost: item.unitCost,
        referenceType: "pos_order_refund",
        referenceId: order.id,
        notes: `Reversal for refunded ${order.orderNo}`,
        userId: user?.id,
      },
      { transaction }
    );
    await item.update({ quantityOnHand: balance }, { transaction });
    lineCount += 1;
  }

  await order.update({ stockRestoredAt: new Date() }, { transaction });
  await recordAudit({
    userId: user?.id,
    action: "inventory.sale.restore",
    module: "inventory",
    entityType: "pos_order",
    entityId: order.id,
    description: `Restored ${lineCount} ingredient(s) for refunded ${order.orderNo}`,
    metadata: { orderNo: order.orderNo, lines: lineCount },
    transaction,
  });

  return { alreadyRestored: false, lines: lineCount };
}

/* ── Dashboard / reports ──────────────────────────────────────────────────── */

export async function inventorySummary() {
  const today = new Date();
  const end = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);

  const [items, lowRows, outCount, expiring, movementCount, missingRecipes] =
    await Promise.all([
      InventoryItem.findAll({
        where: { isActive: true },
        attributes: [
          "id",
          "name",
          "sku",
          "unit",
          "quantityOnHand",
          "reorderThreshold",
          "unitCost",
          "expiresAt",
        ],
      }),
      InventoryItem.findAll({
        where: {
          isActive: true,
          [Op.and]: [
            sequelize.where(
              sequelize.col("quantity_on_hand"),
              Op.lte,
              sequelize.col("reorder_threshold")
            ),
          ],
        },
        order: [["quantityOnHand", "ASC"]],
        limit: 12,
      }),
      InventoryItem.count({ where: { isActive: true, quantityOnHand: { [Op.lte]: 0 } } }),
      InventoryItem.count({
        where: {
          isActive: true,
          expiresAt: { [Op.ne]: null, [Op.lte]: end },
        },
      }),
      StockMovement.count({
        where: { created_at: { [Op.gte]: new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00+08:00`) } },
      }),
      sequelize.query(
        "SELECT COUNT(*) AS total FROM menu_items m " +
          "LEFT JOIN recipes r ON r.menu_item_id = m.id " +
          "WHERE m.is_active = 1 AND r.id IS NULL",
        { type: QueryTypes.SELECT }
      ),
    ]);

  const stockValue = round2(
    items.reduce(
      (sum, item) => sum + Number(item.quantityOnHand) * Number(item.unitCost || 0),
      0
    )
  );

  return {
    totalItems: items.length,
    lowStock: lowRows.length,
    lowRows,
    outOfStock: outCount,
    expiring,
    movementsToday: movementCount,
    missingRecipes: Number(missingRecipes[0]?.total || 0),
    stockValue,
  };
}

export default {
  InventoryError,
  ITEM_UNITS,
  MOVEMENT_TYPES,
  listItems,
  getItem,
  itemOptions,
  createItem,
  updateItem,
  setItemActive,
  recordMovement,
  listMovements,
  listCategories,
  createCategory,
  recipeOverview,
  saveRecipe,
  postSaleConsumption,
  restoreSaleConsumption,
  inventorySummary,
};
