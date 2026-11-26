import { Op, QueryTypes } from "sequelize";
import {
  sequelize,
  PosOrder,
  Payment,
  Reservation,
  RestaurantTable,
  Employee,
  Attendance,
  LeaveRequest,
  AuditLog,
  User,
} from "../models/index.js";
import { can } from "../middleware/auth.js";
import { inventorySummary, listMovements } from "../services/inventoryService.js";
import { manilaDate } from "../services/sequenceService.js";
import { round2 } from "../services/pricingService.js";
import { localDate } from "../services/hrTime.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function range(query) {
  const today = manilaDate();
  const fallbackFrom = `${today.slice(0, 7)}-01`;
  const from = DATE_RE.test(String(query.from || "")) ? query.from : fallbackFrom;
  const to = DATE_RE.test(String(query.to || "")) ? query.to : today;
  const start = new Date(`${from}T00:00:00+08:00`);
  const end = new Date(`${to}T00:00:00+08:00`);
  end.setDate(end.getDate() + 1);
  return { from, to, start, end, today };
}

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  let text = String(value);
  const isDate = value instanceof Date;
  if (isDate) text = value.toISOString();
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function toCsv(headers, rows) {
  return [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => row.map(csvEscape).join(",")),
  ].join("\r\n");
}

function sendCsv(res, filename, csv) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  return res.send(`\uFEFF${csv}`);
}

async function salesReport({ start, end }) {
  const orders = await PosOrder.findAll({
    where: { status: "paid", completedAt: { [Op.gte]: start, [Op.lt]: end } },
    attributes: [
      "id",
      "orderNo",
      "total",
      "taxAmount",
      "discountAmount",
      "serviceCharge",
      "orderType",
      "completedAt",
    ],
    order: [["completedAt", "ASC"]],
  });

  const total = round2(orders.reduce((sum, order) => sum + Number(order.total), 0));
  const tax = round2(orders.reduce((sum, order) => sum + Number(order.taxAmount), 0));
  const discounts = round2(
    orders.reduce((sum, order) => sum + Number(order.discountAmount), 0)
  );

  const daily = await sequelize.query(
    "SELECT DATE(CONVERT_TZ(completed_at, '+00:00', '+08:00')) AS business_date, " +
      "COUNT(*) AS orders, COALESCE(SUM(total), 0) AS sales, " +
      "COALESCE(SUM(tax_amount), 0) AS tax " +
      "FROM pos_orders WHERE status = 'paid' AND completed_at >= ? AND completed_at < ? " +
      "GROUP BY business_date ORDER BY business_date ASC",
    { replacements: [start, end], type: QueryTypes.SELECT }
  );

  const payments = await sequelize.query(
    "SELECT p.method, COUNT(*) AS payments, COALESCE(SUM(p.amount), 0) AS total " +
      "FROM payments p JOIN pos_orders o ON o.id = p.order_id " +
      "WHERE p.status = 'recorded' AND o.status = 'paid' " +
      "AND o.completed_at >= ? AND o.completed_at < ? " +
      "GROUP BY p.method ORDER BY total DESC",
    { replacements: [start, end], type: QueryTypes.SELECT }
  );

  return {
    orders,
    totals: { total, tax, discounts, count: orders.length },
    average: orders.length ? round2(total / orders.length) : 0,
    daily,
    payments,
  };
}

async function reservationReport({ from, to }) {
  const reservations = await Reservation.findAll({
    where: {
      reservationDate: { [Op.gte]: from, [Op.lte]: to },
    },
    attributes: ["id", "code", "guestName", "partySize", "reservationDate", "reservationTime", "status"],
    order: [
      ["reservationDate", "ASC"],
      ["reservationTime", "ASC"],
    ],
  });
  const byStatus = {};
  for (const reservation of reservations) {
    byStatus[reservation.status] = (byStatus[reservation.status] || 0) + 1;
  }
  const [tableCount, occupiedCount] = await Promise.all([
    RestaurantTable.count({ where: { status: { [Op.ne]: "inactive" } } }),
    RestaurantTable.count({ where: { status: "occupied" } }),
  ]);
  return {
    reservations,
    byStatus,
    tableCount,
    occupiedCount,
    utilization: tableCount ? Math.round((occupiedCount / tableCount) * 100) : 0,
  };
}

async function hrReport({ from, to }) {
  const startDate = from;
  const endDate = to;
  const today = localDate();

  const [activeEmployees, attendanceToday, pendingLeave, attendanceRows, headcount] =
    await Promise.all([
      Employee.count({ where: { status: "active" } }),
      Attendance.count({ where: { workDate: today } }),
      LeaveRequest.count({ where: { status: "pending" } }),
      Attendance.findAll({
        where: {
          workDate: {
            [Op.gte]: startDate,
            [Op.lte]: endDate,
          },
        },
        include: [
          {
            model: Employee,
            as: "employee",
            attributes: ["id", "employeeNo", "firstName", "lastName"],
          },
        ],
        order: [
          ["workDate", "DESC"],
          ["id", "DESC"],
        ],
        limit: 200,
      }),
      sequelize.query(
        "SELECT COALESCE(d.name, 'Unassigned') AS department, COUNT(e.id) AS total " +
          "FROM employees e LEFT JOIN departments d ON d.id = e.department_id " +
          "WHERE e.status = 'active' GROUP BY d.id, d.name ORDER BY total DESC",
        { type: QueryTypes.SELECT }
      ),
    ]);

  return {
    activeEmployees,
    attendanceToday,
    pendingLeave,
    attendanceRows,
    headcount,
  };
}

export const index = async (req, res) => {
  const dates = range(req.query);
  // Reports follow the operational owner of each module, not read-only
  // integration access (inventory staff may view POS, cashiers may view
  // reservations, but neither receives the other module's report).
  const permissions = {
    sales: can(req.user, "pos", "update") || can(req.user, "pos", "delete"),
    reservations:
      can(req.user, "reservations", "update") || can(req.user, "reservations", "delete"),
    inventory: can(req.user, "inventory", "update"),
    hr: can(req.user, "hr", "update"),
    audit: can(req.user, "admin", "view"),
  };

  const [sales, reservations, inventory, hr, auditCount, recentAudit] =
    await Promise.all([
      permissions.sales ? salesReport(dates) : null,
      permissions.reservations ? reservationReport(dates) : null,
      permissions.inventory
        ? Promise.all([
            inventorySummary(),
            listMovements({ limit: 20 }),
            sequelize.query(
              "SELECT i.name, i.sku, i.unit, COALESCE(SUM(ABS(sm.quantity_delta)), 0) AS consumed " +
                "FROM stock_movements sm JOIN inventory_items i ON i.id = sm.inventory_item_id " +
                "WHERE sm.type = 'sale' AND sm.created_at >= ? AND sm.created_at < ? " +
                "GROUP BY i.id, i.name, i.sku, i.unit ORDER BY consumed DESC LIMIT 12",
              { replacements: [dates.start, dates.end], type: QueryTypes.SELECT }
            ),
          ])
        : null,
      permissions.hr ? hrReport(dates) : null,
      permissions.audit ? AuditLog.count() : 0,
      permissions.audit
        ? AuditLog.findAll({
            include: [{ model: User, as: "user", attributes: ["id", "name"] }],
            order: [["id", "DESC"]],
            limit: 10,
          })
        : [],
    ]);

  return res.render("reports/index", {
    title: "Reports",
    dates,
    permissions,
    sales,
    reservations,
    inventory: inventory
      ? { summary: inventory[0], movements: inventory[1], usage: inventory[2] }
      : null,
    hr,
    audit: permissions.audit ? { count: auditCount, recent: recentAudit } : null,
    exportBase: `/reports/export.csv?from=${dates.from}&to=${dates.to}`,
  });
};

export const exportCsv = async (req, res) => {
  const type = String(req.query.type || "");
  const dates = range(req.query);
  const filenameDate = `${dates.from}_to_${dates.to}`;

  if (["sales", "payments"].includes(type)) {
    if (!(can(req.user, "pos", "update") || can(req.user, "pos", "delete"))) {
      return res.status(403).send("Access denied");
    }
    const report = await salesReport(dates);
    if (type === "sales") {
      const rows = report.orders.map((order) => [
        order.orderNo,
        order.completedAt,
        order.orderType,
        Number(order.total),
        Number(order.taxAmount),
        Number(order.discountAmount),
        Number(order.serviceCharge),
      ]);
      return sendCsv(
        res,
        `wildflour-sales-${filenameDate}.csv`,
        toCsv(
          ["Order", "Completed at", "Type", "Total", "VAT", "Discount", "Service charge"],
          rows
        )
      );
    }
    return sendCsv(
      res,
      `wildflour-payments-${filenameDate}.csv`,
      toCsv(
        ["Method", "Payments", "Total"],
        report.payments.map((row) => [row.method, row.payments, Number(row.total)])
      )
    );
  }

  if (type === "inventory") {
    if (!can(req.user, "inventory", "update")) return res.status(403).send("Access denied");
    const rows = await sequelize.query(
      "SELECT i.sku, i.name, i.unit, i.quantity_on_hand, i.reorder_threshold, i.unit_cost, " +
        "i.expires_at, i.is_active, COALESCE(c.name, 'Uncategorised') AS category, " +
        "COALESCE(s.name, '') AS supplier " +
        "FROM inventory_items i LEFT JOIN inventory_categories c ON c.id = i.category_id " +
        "LEFT JOIN suppliers s ON s.id = i.supplier_id ORDER BY i.name",
      { type: QueryTypes.SELECT }
    );
    return sendCsv(
      res,
      `wildflour-inventory-${filenameDate}.csv`,
      toCsv(
        ["SKU", "Item", "Unit", "On hand", "Reorder at", "Unit cost", "Expires", "Active", "Category", "Supplier"],
        rows.map((row) => [
          row.sku,
          row.name,
          row.unit,
          Number(row.quantity_on_hand),
          Number(row.reorder_threshold),
          Number(row.unit_cost),
          row.expires_at,
          Number(row.is_active) ? "yes" : "no",
          row.category,
          row.supplier,
        ])
      )
    );
  }

  if (type === "movements") {
    if (!can(req.user, "inventory", "update")) return res.status(403).send("Access denied");
    const rows = await listMovements({
      from: dates.from,
      to: dates.to,
      limit: 500,
    });
    return sendCsv(
      res,
      `wildflour-stock-movements-${filenameDate}.csv`,
      toCsv(
        ["Date", "Type", "SKU", "Item", "Change", "Balance", "Reference", "User", "Notes"],
        rows.map((row) => [
          row.createdAt,
          row.type,
          row.item?.sku,
          row.item?.name,
          Number(row.quantityDelta),
          Number(row.balanceAfter),
          `${row.referenceType || ""}${row.referenceId ? `#${row.referenceId}` : ""}`,
          row.user?.name,
          row.notes,
        ])
      )
    );
  }

  if (type === "reservations") {
    if (!(can(req.user, "reservations", "update") || can(req.user, "reservations", "delete"))) {
      return res.status(403).send("Access denied");
    }
    const report = await reservationReport(dates);
    return sendCsv(
      res,
      `wildflour-reservations-${filenameDate}.csv`,
      toCsv(
        ["Code", "Guest", "Party", "Date", "Time", "Status"],
        report.reservations.map((reservation) => [
          reservation.code,
          reservation.guestName,
          reservation.partySize,
          reservation.reservationDate,
          reservation.reservationTime,
          reservation.status,
        ])
      )
    );
  }

  if (type === "employees") {
    if (!can(req.user, "hr", "update")) return res.status(403).send("Access denied");
    const rows = await sequelize.query(
      "SELECT e.employee_no, e.first_name, e.last_name, e.email, e.phone, e.status, " +
        "e.hire_date, COALESCE(d.name, 'Unassigned') AS department, " +
        "COALESCE(p.title, 'Unassigned') AS position " +
        "FROM employees e LEFT JOIN departments d ON d.id = e.department_id " +
        "LEFT JOIN positions p ON p.id = e.position_id ORDER BY e.last_name, e.first_name",
      { type: QueryTypes.SELECT }
    );
    return sendCsv(
      res,
      `wildflour-employees-${filenameDate}.csv`,
      toCsv(
        ["Employee ID", "First name", "Last name", "Email", "Phone", "Status", "Hire date", "Department", "Position"],
        rows.map((row) => [
          row.employee_no,
          row.first_name,
          row.last_name,
          row.email,
          row.phone,
          row.status,
          row.hire_date,
          row.department,
          row.position,
        ])
      )
    );
  }

  if (type === "usage") {
    if (!can(req.user, "inventory", "update")) return res.status(403).send("Access denied");
    const rows = await sequelize.query(
      "SELECT i.name, i.sku, i.unit, COALESCE(SUM(ABS(sm.quantity_delta)), 0) AS consumed " +
        "FROM stock_movements sm JOIN inventory_items i ON i.id = sm.inventory_item_id " +
        "WHERE sm.type = 'sale' AND sm.created_at >= ? AND sm.created_at < ? " +
        "GROUP BY i.id, i.name, i.sku, i.unit ORDER BY consumed DESC",
      { replacements: [dates.start, dates.end], type: QueryTypes.SELECT }
    );
    return sendCsv(
      res,
      `wildflour-inventory-usage-${filenameDate}.csv`,
      toCsv(
        ["SKU", "Ingredient", "Unit", "Consumed"],
        rows.map((row) => [row.sku, row.name, row.unit, Number(row.consumed)])
      )
    );
  }

  if (type === "attendance") {
    if (!can(req.user, "hr", "update")) return res.status(403).send("Access denied");
    const report = await hrReport(dates);
    return sendCsv(
      res,
      `wildflour-attendance-${filenameDate}.csv`,
      toCsv(
        ["Date", "Employee ID", "Employee", "Time in", "Time out", "Status"],
        report.attendanceRows.map((row) => [
          row.workDate,
          row.employee?.employeeNo,
          row.employee ? `${row.employee.firstName} ${row.employee.lastName}` : "",
          row.timeIn,
          row.timeOut,
          row.status,
        ])
      )
    );
  }

  if (type === "audit") {
    if (!can(req.user, "admin", "view")) return res.status(403).send("Access denied");
    const rows = await AuditLog.findAll({
      where: { created_at: { [Op.gte]: dates.start, [Op.lt]: dates.end } },
      include: [{ model: User, as: "user", attributes: ["id", "name", "email"] }],
      order: [["id", "DESC"]],
      limit: 5000,
    });
    return sendCsv(
      res,
      `wildflour-audit-${filenameDate}.csv`,
      toCsv(
        ["Date", "User", "Module", "Action", "Entity", "Description"],
        rows.map((row) => [
          row.createdAt,
          row.user?.email,
          row.module,
          row.action,
          row.entityType ? `${row.entityType}#${row.entityId || ""}` : "",
          row.description,
        ])
      )
    );
  }

  return res.status(400).send("Unknown export type.");
};

export default { index, exportCsv };
