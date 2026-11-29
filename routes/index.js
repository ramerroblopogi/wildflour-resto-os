import express from "express";
import { homePage } from "../controllers/homeController.js";
import {
  loginPage,
  loginUser,
  registerPage,
  registerUser,
  forgotPasswordPage,
  logoutPage,
  logoutUser,
} from "../controllers/authController.js";
import { index as dashboardIndex } from "../controllers/dashboardController.js";
import {
  system as systemPage,
  users as adminUsers,
  userNew as adminUserNew,
  userEdit as adminUserEdit,
  userCreate as adminUserCreate,
  userUpdate as adminUserUpdate,
  userToggle as adminUserToggle,
  userResetPassword as adminUserResetPassword,
  roles as adminRoles,
  rolePermissionsUpdate as adminRolePermissionsUpdate,
  audit as adminAudit,
} from "../controllers/adminController.js";
import {
  index as importIndex,
  preview as importPreview,
  apply as importApply,
  rejects as importRejects,
} from "../controllers/importController.js";
import {
  index as inventoryIndex,
  itemNew as inventoryItemNew,
  itemCreate as inventoryItemCreate,
  itemShow as inventoryItemShow,
  itemEdit as inventoryItemEdit,
  itemUpdate as inventoryItemUpdate,
  itemToggle as inventoryItemToggle,
  stockAction as inventoryStockAction,
  movements as inventoryMovements,
  recipes as inventoryRecipes,
  recipeSave as inventoryRecipeSave,
  suppliers as inventorySuppliers,
  supplierCreate as inventorySupplierCreate,
  supplierUpdate as inventorySupplierUpdate,
  categories as inventoryCategories,
  categoryCreate as inventoryCategoryCreate,
} from "../controllers/inventoryController.js";
import {
  index as reportsIndex,
  exportCsv as reportsExport,
} from "../controllers/reportsController.js";
import {
  requireAuth,
  requireGuest,
  requirePermission,
  requireAnyPermission,
} from "../middleware/auth.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import {
  dashboard as hrDashboard,
  employeeIndex,
  employeeNew,
  employeeCreate,
  employeeShow,
  employeeEdit,
  employeeUpdate,
  employeeDeactivate,
  me as hrMe,
  myAttendanceHistory,
  myShiftHistory,
} from "../controllers/hrController.js";
import {
  index as attendanceIndex,
  show as attendanceShow,
  clockInAction,
  clockOutAction,
  breakStartAction,
  breakEndAction,
  correctAction as attendanceCorrect,
  exportCsv as attendanceExport,
} from "../controllers/attendanceController.js";
import * as payroll from "../controllers/payrollController.js";
import {
  index as kitchenIndex,
  history as kitchenHistory,
  transitionAction as kitchenTransition,
  cancelAction as kitchenCancel,
  itemReadyAction as kitchenItemReady,
  statuses as kitchenStatuses,
} from "../controllers/kitchenController.js";
import {
  index as shiftIndex,
  schedule as shiftSchedule,
  newShift,
  create as createShiftHandler,
  edit as editShift,
  update as updateShiftHandler,
  cancel as cancelShiftHandler,
  changeStatus as shiftChangeStatus,
} from "../controllers/shiftController.js";
import {
  index as leaveIndex,
  newRequest as newLeaveRequest,
  create as createLeaveRequest,
  show as leaveShow,
  decision as leaveDecision,
  cancel as leaveCancel,
  types as leaveTypes,
  createType as createLeaveType,
  updateType as updateLeaveType,
  deactivateType as deactivateLeaveType,
} from "../controllers/leaveController.js";
import {
  reservationIndex,
  reservationCalendar,
  reservationNewStaff,
  reservationCreateStaff,
  reservationEdit,
  reservationUpdate,
  reservationView,
  reservationTransition,
  reservationCancel,
  reservationPublicNew,
  reservationPublicCreate,
  reservationPublicConfirm,
  reservationPublicStatus,
} from "../controllers/reservationController.js";
import {
  index as posIndex,
  newOrder as posNewOrder,
  createOrderAction as posCreateOrder,
  orders as posOrders,
  orderShow as posOrderShow,
  applyDiscountAction as posApplyDiscount,
  decideDiscountAction as posDecideDiscount,
  paymentAction as posPayment,
  voidAction as posVoid,
  refundAction as posRefund,
  receipt as posReceipt,
  shifts as posShifts,
  openShiftAction as posOpenShift,
  closeShiftAction as posCloseShift,
} from "../controllers/posController.js";

const router = express.Router();

// ── Public ───────────────────────────────────────────────────────────────────
router.get("/", homePage);
router.get("/login", requireGuest, loginPage);
router.post("/login", requireGuest, asyncHandler(loginUser));
router.get("/register", requireGuest, registerPage);
router.post("/register", asyncHandler(registerUser));
router.get("/forgot-password", forgotPasswordPage);

// ── Authenticated ────────────────────────────────────────────────────────────
router.get("/dashboard", requireAuth, asyncHandler(dashboardIndex));
router.get("/logout", requireAuth, logoutPage);
router.post("/logout", requireAuth, asyncHandler(logoutUser));

// ── Reservations (staff) ─────────────────────────────────────────────────────
router.get(
  "/reservations",
  requireAuth,
  requirePermission("reservations", "view"),
  asyncHandler(reservationIndex)
);
router.get(
  "/reservations/calendar",
  requireAuth,
  requirePermission("reservations", "view"),
  asyncHandler(reservationCalendar)
);
router.get(
  "/reservations/new",
  requireAuth,
  requirePermission("reservations", "create"),
  asyncHandler(reservationNewStaff)
);
router.post(
  "/reservations",
  requireAuth,
  requirePermission("reservations", "create"),
  asyncHandler(reservationCreateStaff)
);

// ── Public booking (declared before /reservations/:id) ───────────────────────
router.get(
  "/reservations/public/new",
  requireAuth,
  requirePermission("reservations", "create"),
  asyncHandler(reservationPublicNew)
);
router.post(
  "/reservations/public",
  requireAuth,
  requirePermission("reservations", "create"),
  asyncHandler(reservationPublicCreate)
);
router.get(
  "/reservations/public/confirm/:id",
  requireAuth,
  requirePermission("reservations", "view"),
  asyncHandler(reservationPublicConfirm)
);
router.post(
  "/reservations/public/status",
  requireAuth,
  requirePermission("reservations", "view"),
  asyncHandler(reservationPublicStatus)
);

// ── Reservation detail + edits ───────────────────────────────────────────────
router.get(
  "/reservations/:id",
  requireAuth,
  requirePermission("reservations", "view"),
  asyncHandler(reservationView)
);
router.get(
  "/reservations/:id/edit",
  requireAuth,
  requirePermission("reservations", "update"),
  asyncHandler(reservationEdit)
);
router.post(
  "/reservations/:id",
  requireAuth,
  requirePermission("reservations", "update"),
  asyncHandler(reservationUpdate)
);
router.patch(
  "/reservations/:id",
  requireAuth,
  requirePermission("reservations", "update"),
  asyncHandler(reservationUpdate)
);
router.post(
  "/reservations/:id/transition",
  requireAuth,
  requirePermission("reservations", "update"),
  asyncHandler(reservationTransition)
);
router.post(
  "/reservations/:id/cancel",
  requireAuth,
  requirePermission("reservations", "update"),
  asyncHandler(reservationCancel)
);

// ── HR module (server-side permission checks on every route) ─────────────────
router.get(
  "/hr",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(hrDashboard)
);

// Self-service: any signed-in account linked to an employee record.
router.get("/hr/me", requireAuth, asyncHandler(hrMe));
router.get("/hr/me/attendance", requireAuth, asyncHandler(myAttendanceHistory));
router.get("/hr/me/schedule", requireAuth, asyncHandler(myShiftHistory));
router.post("/hr/attendance/clock-in", requireAuth, asyncHandler(clockInAction));
router.post("/hr/attendance/clock-out", requireAuth, asyncHandler(clockOutAction));
router.post("/hr/attendance/break/start", requireAuth, asyncHandler(breakStartAction));
router.post("/hr/attendance/break/end", requireAuth, asyncHandler(breakEndAction));

// HR attendance management: export and audited corrections.
router.get(
  "/hr/attendance/export.csv",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(attendanceExport)
);
router.get(
  "/hr/attendance/:id",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(attendanceShow)
);
router.post(
  "/hr/attendance/:id/correct",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(attendanceCorrect)
);

// ── Payroll (Admin + HR Staff only) ────────────────────────────────────────
router.get(
  "/hr/payroll",
  requireAuth,
  requirePermission("payroll", "view"),
  asyncHandler(payroll.index)
);
router.post(
  "/hr/payroll",
  requireAuth,
  requirePermission("payroll", "create"),
  asyncHandler(payroll.createAction)
);
router.get(
  "/hr/payroll/:id/export.csv",
  requireAuth,
  requirePermission("payroll", "view"),
  asyncHandler(payroll.exportCsv)
);
router.get(
  "/hr/payroll/:id/payslips/:itemId",
  requireAuth,
  requirePermission("payroll", "view"),
  asyncHandler(payroll.payslip)
);
router.post(
  "/hr/payroll/:id/generate",
  requireAuth,
  requirePermission("payroll", "update"),
  asyncHandler(payroll.generateAction)
);
router.post(
  "/hr/payroll/:id/submit",
  requireAuth,
  requirePermission("payroll", "update"),
  asyncHandler(payroll.submitAction)
);
router.post(
  "/hr/payroll/:id/approve",
  requireAuth,
  requirePermission("payroll", "update"),
  asyncHandler(payroll.approveAction)
);
router.post(
  "/hr/payroll/:id/pay",
  requireAuth,
  requirePermission("payroll", "update"),
  asyncHandler(payroll.payAction)
);
router.post(
  "/hr/payroll/:id/cancel",
  requireAuth,
  requirePermission("payroll", "delete"),
  asyncHandler(payroll.cancelAction)
);
router.post(
  "/hr/payroll/:id/adjustments",
  requireAuth,
  requirePermission("payroll", "update"),
  asyncHandler(payroll.adjustmentAddAction)
);
router.post(
  "/hr/payroll/:id/adjustments/:adjustmentId/remove",
  requireAuth,
  requirePermission("payroll", "update"),
  asyncHandler(payroll.adjustmentRemoveAction)
);
router.get(
  "/hr/payroll/:id",
  requireAuth,
  requirePermission("payroll", "view"),
  asyncHandler(payroll.show)
);

// ── Kitchen management ───────────────────────────────────────────────────
router.get(
  "/kitchen",
  requireAuth,
  requirePermission("kitchen", "view"),
  asyncHandler(kitchenIndex)
);
router.get(
  "/kitchen/history",
  requireAuth,
  requirePermission("kitchen", "view"),
  asyncHandler(kitchenHistory)
);
router.get(
  "/kitchen/api/statuses",
  requireAuth,
  requireAnyPermission([{ module: "kitchen" }, { module: "pos" }]),
  asyncHandler(kitchenStatuses)
);
router.post(
  "/kitchen/orders/:id/items/:itemId/ready",
  requireAuth,
  requirePermission("kitchen", "update"),
  asyncHandler(kitchenItemReady)
);
router.post(
  "/kitchen/orders/:id/cancel",
  requireAuth,
  requirePermission("kitchen", "update"),
  asyncHandler(kitchenCancel)
);
router.post(
  "/kitchen/orders/:id/:action",
  requireAuth,
  requirePermission("kitchen", "update"),
  asyncHandler(kitchenTransition)
);

// Employees
router.get(
  "/hr/employees",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(employeeIndex)
);
router.get(
  "/hr/employees/new",
  requireAuth,
  requirePermission("hr", "create"),
  asyncHandler(employeeNew)
);
router.post(
  "/hr/employees",
  requireAuth,
  requirePermission("hr", "create"),
  asyncHandler(employeeCreate)
);
router.get(
  "/hr/employees/:id",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(employeeShow)
);
router.get(
  "/hr/employees/:id/edit",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(employeeEdit)
);
router.post(
  "/hr/employees/:id",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(employeeUpdate)
);
router.post(
  "/hr/employees/:id/deactivate",
  requireAuth,
  requirePermission("hr", "delete"),
  asyncHandler(employeeDeactivate)
);

// Attendance
router.get(
  "/hr/attendance",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(attendanceIndex)
);

// Shifts
router.get(
  "/hr/shifts",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(shiftIndex)
);
router.get(
  "/hr/shifts/schedule",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(shiftSchedule)
);
router.get(
  "/hr/shifts/new",
  requireAuth,
  requirePermission("hr", "create"),
  asyncHandler(newShift)
);
router.post(
  "/hr/shifts",
  requireAuth,
  requirePermission("hr", "create"),
  asyncHandler(createShiftHandler)
);
router.get(
  "/hr/shifts/:id/edit",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(editShift)
);
router.post(
  "/hr/shifts/:id/status",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(shiftChangeStatus)
);
router.post(
  "/hr/shifts/:id/cancel",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(cancelShiftHandler)
);
router.post(
  "/hr/shifts/:id",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(updateShiftHandler)
);

// Leave
router.get(
  "/hr/leave",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(leaveIndex)
);
router.get(
  "/hr/leave/types",
  requireAuth,
  requirePermission("hr", "view"),
  asyncHandler(leaveTypes)
);
router.post(
  "/hr/leave/types",
  requireAuth,
  requirePermission("hr", "create"),
  asyncHandler(createLeaveType)
);
router.post(
  "/hr/leave/types/:id/deactivate",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(deactivateLeaveType)
);
router.post(
  "/hr/leave/types/:id",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(updateLeaveType)
);
router.get("/hr/leave/new", requireAuth, asyncHandler(newLeaveRequest));
router.post("/hr/leave", requireAuth, asyncHandler(createLeaveRequest));
router.get("/hr/leave/:id", requireAuth, asyncHandler(leaveShow));
router.post(
  "/hr/leave/:id/decision",
  requireAuth,
  requirePermission("hr", "update"),
  asyncHandler(leaveDecision)
);
router.post("/hr/leave/:id/cancel", requireAuth, asyncHandler(leaveCancel));

// ── POS (P4) ─────────────────────────────────────────────────────────────────
router.get(
  "/pos",
  requireAuth,
  requirePermission("pos", "view"),
  asyncHandler(posIndex)
);

// Static routes are declared before /pos/orders/:id.
router.get(
  "/pos/orders/new",
  requireAuth,
  requirePermission("pos", "create"),
  asyncHandler(posNewOrder)
);
router.post(
  "/pos/orders",
  requireAuth,
  requirePermission("pos", "create"),
  asyncHandler(posCreateOrder)
);
router.get(
  "/pos/orders",
  requireAuth,
  requirePermission("pos", "view"),
  asyncHandler(posOrders)
);
router.get(
  "/pos/shifts",
  requireAuth,
  requirePermission("pos", "view"),
  asyncHandler(posShifts)
);
router.post(
  "/pos/shifts/open",
  requireAuth,
  requirePermission("pos", "update"),
  asyncHandler(posOpenShift)
);
router.post(
  "/pos/shifts/:id/close",
  requireAuth,
  requirePermission("pos", "update"),
  asyncHandler(posCloseShift)
);

router.get(
  "/pos/orders/:id",
  requireAuth,
  requirePermission("pos", "view"),
  asyncHandler(posOrderShow)
);
router.get(
  "/pos/orders/:id/receipt",
  requireAuth,
  requirePermission("pos", "view"),
  asyncHandler(posReceipt)
);
router.post(
  "/pos/orders/:id/discount",
  requireAuth,
  requirePermission("pos", "update"),
  asyncHandler(posApplyDiscount)
);
router.post(
  "/pos/orders/:id/discount/approve",
  requireAuth,
  requirePermission("pos", "delete"),
  asyncHandler(posDecideDiscount)
);
router.post(
  "/pos/orders/:id/payments",
  requireAuth,
  requirePermission("pos", "update"),
  asyncHandler(posPayment)
);
router.post(
  "/pos/orders/:id/void",
  requireAuth,
  requirePermission("pos", "delete"),
  asyncHandler(posVoid)
);
router.post(
  "/pos/orders/:id/refund",
  requireAuth,
  requirePermission("pos", "delete"),
  asyncHandler(posRefund)
);

// ── Inventory ────────────────────────────────────────────────────────────────
router.get(
  "/inventory",
  requireAuth,
  requirePermission("inventory", "view"),
  asyncHandler(inventoryIndex)
);
router.get(
  "/inventory/items/new",
  requireAuth,
  requirePermission("inventory", "create"),
  asyncHandler(inventoryItemNew)
);
router.post(
  "/inventory/items",
  requireAuth,
  requirePermission("inventory", "create"),
  asyncHandler(inventoryItemCreate)
);
router.get(
  "/inventory/movements",
  requireAuth,
  requirePermission("inventory", "view"),
  asyncHandler(inventoryMovements)
);
router.get(
  "/inventory/recipes",
  requireAuth,
  requirePermission("inventory", "view"),
  asyncHandler(inventoryRecipes)
);
router.post(
  "/inventory/recipes/:menuItemId",
  requireAuth,
  requirePermission("inventory", "update"),
  asyncHandler(inventoryRecipeSave)
);
router.get(
  "/inventory/suppliers",
  requireAuth,
  requirePermission("inventory", "view"),
  asyncHandler(inventorySuppliers)
);
router.post(
  "/inventory/suppliers",
  requireAuth,
  requirePermission("inventory", "create"),
  asyncHandler(inventorySupplierCreate)
);
router.post(
  "/inventory/suppliers/:id",
  requireAuth,
  requirePermission("inventory", "update"),
  asyncHandler(inventorySupplierUpdate)
);
router.get(
  "/inventory/categories",
  requireAuth,
  requirePermission("inventory", "view"),
  asyncHandler(inventoryCategories)
);
router.post(
  "/inventory/categories",
  requireAuth,
  requirePermission("inventory", "create"),
  asyncHandler(inventoryCategoryCreate)
);
router.get(
  "/inventory/items/:id/edit",
  requireAuth,
  requirePermission("inventory", "update"),
  asyncHandler(inventoryItemEdit)
);
router.post(
  "/inventory/items/:id/stock",
  requireAuth,
  requirePermission("inventory", "update"),
  asyncHandler(inventoryStockAction)
);
router.post(
  "/inventory/items/:id/active",
  requireAuth,
  requirePermission("inventory", "delete"),
  asyncHandler(inventoryItemToggle)
);
router.post(
  "/inventory/items/:id",
  requireAuth,
  requirePermission("inventory", "update"),
  asyncHandler(inventoryItemUpdate)
);
router.get(
  "/inventory/items/:id",
  requireAuth,
  requirePermission("inventory", "view"),
  asyncHandler(inventoryItemShow)
);

// ── Reports ──────────────────────────────────────────────────────────────────
router.get(
  "/reports",
  requireAuth,
  requirePermission("reports", "view"),
  asyncHandler(reportsIndex)
);
router.get(
  "/reports/export.csv",
  requireAuth,
  requirePermission("reports", "view"),
  asyncHandler(reportsExport)
);

// ── Administration (server-side permission checks) ────────────────────────────
// Business-data import: Admin only, on every route and every action.
router.get(
  "/admin/imports",
  requireAuth,
  requirePermission("admin", "view"),
  asyncHandler(importIndex)
);
router.post(
  "/admin/imports/preview",
  requireAuth,
  requirePermission("admin", "update"),
  asyncHandler(importPreview)
);
router.get(
  "/admin/imports/:batchId/rejects.csv",
  requireAuth,
  requirePermission("admin", "update"),
  asyncHandler(importRejects)
);
router.post(
  "/admin/imports/:batchId/apply",
  requireAuth,
  requirePermission("admin", "update"),
  asyncHandler(importApply)
);

router.get(
  "/admin/system",
  requireAuth,
  requirePermission("admin", "view"),
  asyncHandler(systemPage)
);
router.get(
  "/admin/users",
  requireAuth,
  requirePermission("admin", "view"),
  asyncHandler(adminUsers)
);
router.get(
  "/admin/users/new",
  requireAuth,
  requirePermission("admin", "create"),
  asyncHandler(adminUserNew)
);
router.post(
  "/admin/users",
  requireAuth,
  requirePermission("admin", "create"),
  asyncHandler(adminUserCreate)
);
router.get(
  "/admin/users/:id/edit",
  requireAuth,
  requirePermission("admin", "update"),
  asyncHandler(adminUserEdit)
);
router.post(
  "/admin/users/:id/toggle",
  requireAuth,
  requirePermission("admin", "delete"),
  asyncHandler(adminUserToggle)
);
router.post(
  "/admin/users/:id/reset-password",
  requireAuth,
  requirePermission("admin", "update"),
  asyncHandler(adminUserResetPassword)
);
router.post(
  "/admin/users/:id",
  requireAuth,
  requirePermission("admin", "update"),
  asyncHandler(adminUserUpdate)
);
router.get(
  "/admin/roles",
  requireAuth,
  requirePermission("admin", "view"),
  asyncHandler(adminRoles)
);
router.post(
  "/admin/roles/:slug/permissions",
  requireAuth,
  requirePermission("admin", "update"),
  asyncHandler(adminRolePermissionsUpdate)
);
router.get(
  "/admin/audit",
  requireAuth,
  requirePermission("admin", "view"),
  asyncHandler(adminAudit)
);

export default router;
