import { buildSort } from "../services/sorting.js";
import { can } from "../middleware/auth.js";
import {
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
  inventorySummary,
} from "../services/inventoryService.js";
import { InventoryCategory, Supplier, InventoryItem } from "../models/index.js";
import { recordAudit } from "../services/auditService.js";

function flags(user) {
  return {
    canCreate: can(user, "inventory", "create"),
    canUpdate: can(user, "inventory", "update"),
    canDelete: can(user, "inventory", "delete"),
  };
}

function pageLinks({ basePath, query, page, pageCount }) {
  const build = (target) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) {
      if (key === "page" || value === undefined || value === "") continue;
      params.set(key, value);
    }
    if (target > 1) params.set("page", String(target));
    const suffix = params.toString();
    return suffix ? `${basePath}?${suffix}` : basePath;
  };
  return {
    page,
    pageCount,
    prev: page > 1 ? build(page - 1) : null,
    next: page < pageCount ? build(page + 1) : null,
  };
}

function invalidate(req, res, error, { path, title, extra = {} }) {
  if (!(error instanceof InventoryError)) throw error;
  req.flash("error_msg", error.message);
  return res.status(error.status >= 400 && error.status < 500 ? 200 : 500).render(path, {
    title,
    errorMessage: error.message,
    ...extra,
  });
}

export const index = async (req, res) => {
  const sort = buildSort({
    basePath: "/inventory",
    query: req.query,
    allowed: {
      name: { order: (dir) => [["name", dir.toUpperCase()]] },
      sku: { order: (dir) => [["sku", dir.toUpperCase()]] },
      category: { order: (dir) => [["category", "name", dir.toUpperCase()]] },
      quantity: { order: (dir) => [["quantityOnHand", dir.toUpperCase()]] },
      reorder: { order: (dir) => [["reorderThreshold", dir.toUpperCase()]] },
      cost: { order: (dir) => [["unitCost", dir.toUpperCase()]] },
      supplier: { order: (dir) => [["supplier", "name", dir.toUpperCase()]] },
      added: { order: (dir) => [["created_at", dir.toUpperCase()]] },
    },
    defaultKey: "name",
    defaultDir: "asc",
  });

  const [list, summary, categories, suppliers] = await Promise.all([
    listItems({
      q: req.query.q || "",
      categoryId: req.query.category || null,
      status: req.query.status || "",
      page: req.query.page || 1,
      pageSize: req.query.pageSize || 25,
      order: sort.order,
    }),
    inventorySummary(),
    listCategories(),
    Supplier.findAll({ where: { isActive: true }, order: [["name", "ASC"]] }),
  ]);

  return res.render("inventory/index", {
    title: "Inventory",
    ...flags(req.user),
    summary,
    items: list.rows,
    total: list.total,
    categories,
    suppliers,
    filters: {
      q: req.query.q || "",
      category: req.query.category || "",
      status: req.query.status || "",
    },
    sort,
    pagination: pageLinks({
      basePath: "/inventory",
      query: req.query,
      page: list.page,
      pageCount: list.pageCount,
    }),
  });
};

async function formPayload(extra = {}) {
  const options = await itemOptions();
  return { ...options, units: ITEM_UNITS, ...extra };
}

export const itemNew = async (req, res) =>
  res.render("inventory/item-form", {
    title: "New inventory item",
    mode: "create",
    ...flags(req.user),
    ...(await formPayload({
      form: {},
      errorMessage: null,
      categories: await InventoryCategory.findAll({ order: [["name", "ASC"]] }),
    })),
  });

export const itemCreate = async (req, res) => {
  try {
    const item = await createItem({ input: req.body, user: req.user, req });
    req.flash("success_msg", `Inventory item ${item.sku} created.`);
    return res.redirect(`/inventory/items/${item.id}`);
  } catch (error) {
    if (!(error instanceof InventoryError)) throw error;
    const payload = await formPayload({
      mode: "create",
      form: req.body,
      errorMessage: error.message,
      categories: await InventoryCategory.findAll({ order: [["name", "ASC"]] }),
    });
    return res.status(error.status && error.status < 500 ? 400 : 500).render("inventory/item-form", {
      title: "New inventory item",
      ...flags(req.user),
      ...payload,
    });
  }
};

export const itemShow = async (req, res) => {
  const [item, movements, suppliers] = await Promise.all([
    getItem(req.params.id),
    listMovements({ itemId: req.params.id, limit: 60 }),
    Supplier.findAll({ where: { isActive: true }, order: [["name", "ASC"]] }),
  ]);
  return res.render("inventory/item-show", {
    title: item.name,
    ...flags(req.user),
    item,
    movements,
    suppliers,
    movementTypes: MOVEMENT_TYPES,
    today: new Date().toISOString().slice(0, 10),
  });
};

export const itemEdit = async (req, res) => {
  const item = await getItem(req.params.id);
  const payload = await formPayload({
    mode: "edit",
    form: item.get({ plain: true }),
    errorMessage: null,
    categories: await InventoryCategory.findAll({ order: [["name", "ASC"]] }),
  });
  return res.render("inventory/item-form", {
    title: `Edit ${item.name}`,
    ...flags(req.user),
    ...payload,
  });
};

export const itemUpdate = async (req, res) => {
  const item = await getItem(req.params.id);
  try {
    await updateItem({ id: item.id, input: req.body, user: req.user, req });
    req.flash("success_msg", "Inventory item updated.");
    return res.redirect(`/inventory/items/${item.id}`);
  } catch (error) {
    if (!(error instanceof InventoryError)) throw error;
    const payload = await formPayload({
      mode: "edit",
      form: { ...req.body, id: item.id },
      errorMessage: error.message,
      categories: await InventoryCategory.findAll({ order: [["name", "ASC"]] }),
    });
    return res.status(400).render("inventory/item-form", {
      title: `Edit ${item.name}`,
      ...flags(req.user),
      ...payload,
    });
  }
};

export const itemToggle = async (req, res) => {
  const item = await getItem(req.params.id);
  const active = String(req.body.active) === "1";
  try {
    await setItemActive({ id: item.id, active, user: req.user, req });
    req.flash("success_msg", `${item.name} is now ${active ? "active" : "inactive"}.`);
  } catch (error) {
    if (!(error instanceof InventoryError)) throw error;
    req.flash("error_msg", error.message);
  }
  return res.redirect(`/inventory/items/${item.id}`);
};

export const stockAction = async (req, res) => {
  try {
    const result = await recordMovement({
      id: req.params.id,
      type: req.body.type,
      quantity: req.body.quantity,
      reason: req.body.reason,
      unitCost: req.body.unit_cost,
      supplierId: req.body.supplier_id || null,
      referenceNo: req.body.reference_no,
      user: req.user,
      req,
    });
    req.flash(
      "success_msg",
      `Stock updated: ${result.item.name} now at ${Number(result.balance).toFixed(3)} ${result.item.unit}.`
    );
  } catch (error) {
    if (!(error instanceof InventoryError)) throw error;
    req.flash("error_msg", error.message);
  }
  return res.redirect(`/inventory/items/${req.params.id}`);
};

export const movements = async (req, res) => {
  const [rows, items] = await Promise.all([
    listMovements({
      itemId: req.query.item || null,
      type: req.query.type || "",
      from: req.query.from || null,
      to: req.query.to || null,
      limit: req.query.limit || 100,
    }),
    InventoryItem.findAll({ attributes: ["id", "name", "sku"], order: [["name", "ASC"]] }),
  ]);
  return res.render("inventory/movements", {
    title: "Stock movements",
    rows,
    items,
    filters: {
      item: req.query.item || "",
      type: req.query.type || "",
      from: req.query.from || "",
      to: req.query.to || "",
    },
  });
};

export const recipes = async (req, res) => {
  const overview = await recipeOverview();
  const selectedId = Number(req.query.menu) || overview.menuItems[0]?.id || null;
  const selected = overview.menuItems.find((item) => item.id === selectedId) || null;
  return res.render("inventory/recipes", {
    title: "Recipes",
    ...flags(req.user),
    ...overview,
    selected,
    blankRows: [1, 2, 3, 4, 5],
  });
};

export const recipeSave = async (req, res) => {
  const inventoryIds = [].concat(req.body.inventory_item_id || []);
  const quantities = [].concat(req.body.quantity || []);
  const lines = inventoryIds.map((inventoryItemId, index) => ({
    inventoryItemId,
    quantity: quantities[index],
  }));
  try {
    await saveRecipe({
      menuItemId: Number(req.params.menuItemId),
      lines,
      user: req.user,
      req,
    });
    req.flash("success_msg", "Recipe saved. New POS payments will use these quantities.");
    return res.redirect(`/inventory/recipes?menu=${req.params.menuItemId}`);
  } catch (error) {
    if (!(error instanceof InventoryError)) throw error;
    req.flash("error_msg", error.message);
    return res.redirect(`/inventory/recipes?menu=${req.params.menuItemId}`);
  }
};

export const suppliers = async (req, res) => {
  const [rows, categories] = await Promise.all([
    Supplier.findAll({
      include: [{ model: InventoryItem, as: "items", attributes: ["id"], required: false }],
      order: [
        ["is_active", "DESC"],
        ["name", "ASC"],
      ],
    }),
    InventoryCategory.findAll({ order: [["name", "ASC"]] }),
  ]);
  return res.render("inventory/suppliers", {
    title: "Suppliers",
    ...flags(req.user),
    suppliers: rows,
    categories,
    errorMessage: null,
  });
};

export const supplierCreate = async (req, res) => {
  const name = String(req.body.name || "").trim();
  if (name.length < 2) {
    req.flash("error_msg", "Supplier name is required.");
    return res.redirect("/inventory/suppliers");
  }
  const existing = await Supplier.findOne({ where: { name } });
  if (existing) {
    req.flash("error_msg", "A supplier with that name already exists.");
    return res.redirect("/inventory/suppliers");
  }
  const supplier = await Supplier.create({
    name,
    contactPerson: req.body.contact_person || null,
    email: req.body.email || null,
    phone: req.body.phone || null,
    address: req.body.address || null,
    notes: req.body.notes || null,
    isActive: true,
  });
  await recordAudit({
    userId: req.user.id,
    action: "inventory.supplier.create",
    module: "inventory",
    entityType: "supplier",
    entityId: supplier.id,
    description: `Created supplier ${supplier.name}`,
    req,
  });
  req.flash("success_msg", `Supplier ${supplier.name} created.`);
  return res.redirect("/inventory/suppliers");
};

export const supplierUpdate = async (req, res) => {
  const supplier = await Supplier.findByPk(req.params.id);
  if (!supplier) {
    req.flash("error_msg", "Supplier not found.");
    return res.redirect("/inventory/suppliers");
  }
  const active = req.body.is_active === undefined ? supplier.isActive : req.body.is_active === "1";
  await supplier.update({
    name: String(req.body.name || supplier.name).trim(),
    contactPerson: req.body.contact_person || null,
    email: req.body.email || null,
    phone: req.body.phone || null,
    address: req.body.address || null,
    notes: req.body.notes || null,
    isActive: active,
  });
  await recordAudit({
    userId: req.user.id,
    action: "inventory.supplier.update",
    module: "inventory",
    entityType: "supplier",
    entityId: supplier.id,
    description: `Updated supplier ${supplier.name}${active ? "" : " (inactive)"}`,
    req,
  });
  req.flash("success_msg", "Supplier updated.");
  return res.redirect("/inventory/suppliers");
};

export const categories = async (req, res) => {
  const rows = await listCategories();
  return res.render("inventory/categories", {
    title: "Inventory categories",
    ...flags(req.user),
    categories: rows,
  });
};

export const categoryCreate = async (req, res) => {
  try {
    await createCategory({
      name: req.body.name,
      description: req.body.description,
      user: req.user,
      req,
    });
    req.flash("success_msg", "Category created.");
  } catch (error) {
    if (!(error instanceof InventoryError)) throw error;
    req.flash("error_msg", error.message);
  }
  return res.redirect("/inventory/categories");
};

export default {
  index,
  itemNew,
  itemCreate,
  itemShow,
  itemEdit,
  itemUpdate,
  itemToggle,
  stockAction,
  movements,
  recipes,
  recipeSave,
  suppliers,
  supplierCreate,
  supplierUpdate,
  categories,
  categoryCreate,
};
