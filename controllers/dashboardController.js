import { Op, QueryTypes } from "sequelize";
import {
  sequelize,
  User,
  Role,
  Employee,
  MenuItem,
  InventoryItem,
  AuditLog,
  PosOrder,
  PosShift,
  Reservation,
  RestaurantTable,
  Attendance,
  LeaveRequest,
  Department,
} from "../models/index.js";
import { can } from "../middleware/auth.js";
import { inventorySummary } from "../services/inventoryService.js";
import { manilaDate } from "../services/sequenceService.js";
import { localDate } from "../services/hrTime.js";
import { attendanceRoster } from "../services/attendanceService.js";
import { buildSort } from "../services/sorting.js";
import { round2 } from "../services/pricingService.js";

function todayRange() {
  const start = new Date(`${manilaDate()}T00:00:00+08:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

async function migrationSummary() {
  try {
    return await sequelize.query(
      "SELECT name, batch, applied_at FROM schema_migrations ORDER BY name",
      { type: QueryTypes.SELECT }
    );
  } catch {
    return [];
  }
}

/**
 * One dashboard, scoped by permission. A role never receives a number for a
 * module it cannot open, and the queries for hidden sections are not run.
 */
export const index = async (req, res) => {
  const user = req.user;
  const allowed = {
    admin: can(user, "admin", "view"),
    hr: can(user, "hr", "view"),
    inventory: can(user, "inventory", "view"),
    pos: can(user, "pos", "update") || can(user, "pos", "delete"),
    reservations:
      can(user, "reservations", "update") || can(user, "reservations", "delete"),
    reports: can(user, "reports", "view"),
  };
  const { start, end } = todayRange();
  const today = manilaDate();
  const expiryWindow = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  const [migrations, recentAudit, adminData, hrData, inventoryData, posData, reservationData] =
    await Promise.all([
      migrationSummary(),
      AuditLog.findAll({
        where: allowed.admin ? {} : { userId: user.id },
        include: [{ model: User, as: "user", attributes: ["id", "name"] }],
        order: [["id", "DESC"]],
        limit: 8,
      }),
      allowed.admin
        ? Promise.all([
            User.count(),
            User.count({ where: { isActive: true } }),
            Role.count(),
            Employee.count(),
            Employee.count({ where: { status: "active" } }),
            PosOrder.sum("total", {
              where: { status: "paid", completedAt: { [Op.gte]: start, [Op.lt]: end } },
            }),
            PosOrder.count({
              where: { status: "paid", completedAt: { [Op.gte]: start, [Op.lt]: end } },
            }),
            Reservation.count({
              where: { reservationDate: today, status: { [Op.notIn]: ["cancelled", "rejected"] } },
            }),
            PosOrder.count({ where: { discountStatus: "pending" } }),
            AuditLog.count(),
            User.count({ where: { employeeId: { [Op.ne]: null } } }),
            InventoryItem.count({
              where: { isActive: true, expiresAt: { [Op.ne]: null, [Op.lte]: expiryWindow } },
            }),
          ])
        : null,
      allowed.hr
        ? Promise.all([
            Employee.count({ where: { status: "active" } }),
            Employee.count({ where: { status: "on_leave" } }),
            Attendance.count({ where: { workDate: localDate() } }),
            LeaveRequest.count({ where: { status: "pending" } }),
          ])
        : null,
      allowed.inventory ? inventorySummary() : null,
      allowed.pos
        ? Promise.all([
            PosOrder.sum("total", {
              where: { status: "paid", completedAt: { [Op.gte]: start, [Op.lt]: end } },
            }),
            PosOrder.count({
              where: { status: "paid", completedAt: { [Op.gte]: start, [Op.lt]: end } },
            }),
            PosOrder.count({ where: { status: "open" } }),
            PosShift.findOne({ where: { status: "open" } }),
            MenuItem.count({ where: { isActive: true, isAvailable: true } }),
          ])
        : null,
      allowed.reservations
        ? Promise.all([
            Reservation.count({
              where: { reservationDate: today, status: { [Op.notIn]: ["cancelled", "rejected"] } },
            }),
            Reservation.count({ where: { reservationDate: today, status: "pending" } }),
            Reservation.count({ where: { reservationDate: today, status: "seated" } }),
            RestaurantTable.count({ where: { status: "available" } }),
            RestaurantTable.count({ where: { status: { [Op.ne]: "inactive" } } }),
            Reservation.count({ where: { reservationDate: today, status: "confirmed" } }),
            Reservation.count({ where: { reservationDate: today, status: "completed" } }),
          ])
        : null,
    ]);

  const admin = adminData
    ? {
        totalUsers: adminData[0],
        activeUsers: adminData[1],
        roleCount: adminData[2],
        employeeCount: adminData[3],
        activeEmployees: adminData[4],
        salesToday: round2(adminData[5] || 0),
        paidOrdersToday: adminData[6],
        reservationsToday: adminData[7],
        pendingApprovals: adminData[8],
        auditCount: adminData[9],
        employeesWithAccounts: adminData[10],
        employeesWithoutAccounts: Math.max(0, adminData[3] - adminData[10]),
        expiringItems: adminData[11],
      }
    : null;

  const hr = hrData
    ? {
        activeEmployees: hrData[0],
        onLeave: hrData[1],
        attendanceToday: hrData[2],
        pendingLeave: hrData[3],
      }
    : null;

  const pos = posData
    ? {
        salesToday: round2(posData[0] || 0),
        paidOrdersToday: posData[1],
        openOrders: posData[2],
        shift: posData[3],
        availableMenu: posData[4],
      }
    : null;

  const reservations = reservationData
    ? {
        todayTotal: reservationData[0],
        pending: reservationData[1],
        seated: reservationData[2],
        availableTables: reservationData[3],
        totalTables: reservationData[4],
        confirmed: reservationData[5],
        completed: reservationData[6],
      }
    : null;

  /* Individual attendance overview — Admin and HR Staff only. No salary data. */
  let attendanceOverview = null;
  if (allowed.hr) {
    const requested = String(req.query.date || "");
    const attDate = /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : localDate();
    const attSort = buildSort({
      basePath: "/dashboard",
      query: req.query,
      allowed: {
        employee: { order: () => [] },
        employeeNo: { order: () => [] },
        department: { order: () => [] },
        timeIn: { order: () => [] },
        status: { order: () => [] },
        worked: { order: () => [] },
      },
      defaultKey: "employee",
      defaultDir: "asc",
    });
    const roster = await attendanceRoster({
      date: attDate,
      search: req.query.attQ || "",
      status: req.query.attStatus || "",
      departmentId: req.query.attDept || null,
      sort: { key: attSort.key, dir: attSort.dir },
    });
    attendanceOverview = {
      ...roster,
      sort: attSort,
      filters: {
        q: req.query.attQ || "",
        status: req.query.attStatus || "",
        departmentId: req.query.attDept || "",
      },
      departments: await Department.findAll({
        attributes: ["id", "name"],
        order: [["name", "ASC"]],
      }),
      statuses: [
        "present",
        "late",
        "on_break",
        "half_day",
        "absent",
        "on_leave",
        "not_yet",
      ],
    };
  }

  return res.render("dashboard", {
    title: "Dashboard",
    allowed,
    admin,
    hr,
    inventory: inventoryData,
    pos,
    reservations,
    migrations,
    recentAudit,
    attendance: attendanceOverview,
    sort: attendanceOverview ? attendanceOverview.sort : null,
    account: {
      name: user.name,
      email: user.email,
      role: user.role?.name || "No role",
      employeeNo: user.employee?.employeeNo || null,
      modules: (user.role?.permissions || [])
        .filter((permission) => permission.canView)
        .map((permission) => permission.module),
    },
  });
};

export default { index };
