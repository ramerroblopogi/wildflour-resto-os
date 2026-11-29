/**
 * Importing this module registers every Sequelize model and association.
 * index.js imports it once at boot so `include` works in controllers.
 */
import { sequelize } from "./db.js";
import { User } from "./userModel.js";
import { Role } from "./roleModel.js";
import { RolePermission } from "./rolePermissionModel.js";
import { Employee } from "./employeeModel.js";
import { AuditLog } from "./auditLogModel.js";
import { Session } from "./sessionModel.js";
import { Setting } from "./settingModel.js";
import { MenuItem } from "./menuItemModel.js";
import { InventoryItem } from "./inventoryItemModel.js";
import { InventoryCategory } from "./inventoryCategoryModel.js";
import { Supplier } from "./supplierModel.js";
import { Recipe } from "./recipeModel.js";
import { StockMovement } from "./stockMovementModel.js";
import { Guest } from "./guestModel.js";
import { RestaurantTable } from "./restaurantTableModel.js";
import { Reservation } from "./reservationModel.js";
import { ReservationTable } from "./reservationTableModel.js";
import { ReservationStatusHistory } from "./reservationStatusHistoryModel.js";
import { Department } from "./departmentModel.js";
import { Position } from "./positionModel.js";
import { Attendance } from "./attendanceModel.js";
import { Shift } from "./shiftModel.js";
import { LeaveType } from "./leaveTypeModel.js";
import { LeaveRequest } from "./leaveRequestModel.js";
import { EmployeeStatusHistory } from "./employeeStatusHistoryModel.js";
import { MenuCategory } from "./menuCategoryModel.js";
import { PosOrder } from "./posOrderModel.js";
import { PosOrderItem } from "./posOrderItemModel.js";
import { Payment } from "./paymentModel.js";
import { PosShift } from "./posShiftModel.js";
import { PosReceipt } from "./posReceiptModel.js";
import { PosRefund } from "./posRefundModel.js";
import { PosDocumentSequence } from "./posDocumentSequenceModel.js";
import { PayrollPeriod } from "./payrollPeriodModel.js";
import { PayrollItem } from "./payrollItemModel.js";
import { PayrollAdjustment } from "./payrollAdjustmentModel.js";

Role.hasMany(RolePermission, {
  foreignKey: "roleId",
  as: "permissions",
  onDelete: "CASCADE",
});
RolePermission.belongsTo(Role, { foreignKey: "roleId", as: "role" });

Role.hasMany(User, { foreignKey: "roleId", as: "users" });
User.belongsTo(Role, { foreignKey: "roleId", as: "role" });

Employee.hasOne(User, { foreignKey: "employeeId", as: "account" });
User.belongsTo(Employee, { foreignKey: "employeeId", as: "employee" });

AuditLog.belongsTo(User, { foreignKey: "userId", as: "user" });

// ── Reservations ─────────────────────────────────────────────────────────────
Guest.hasMany(Reservation, { foreignKey: "guestId", as: "reservations" });
Reservation.belongsTo(Guest, { foreignKey: "guestId", as: "guest" });

User.hasMany(Reservation, {
  foreignKey: "createdBy",
  as: "createdReservations",
});
Reservation.belongsTo(User, { foreignKey: "createdBy", as: "creator" });

Reservation.belongsToMany(RestaurantTable, {
  through: ReservationTable,
  foreignKey: "reservationId",
  otherKey: "tableId",
  as: "tables",
});
RestaurantTable.belongsToMany(Reservation, {
  through: ReservationTable,
  foreignKey: "tableId",
  otherKey: "reservationId",
  as: "reservations",
});

Reservation.hasMany(ReservationTable, {
  foreignKey: "reservationId",
  as: "tableAssignments",
  onDelete: "CASCADE",
});
ReservationTable.belongsTo(Reservation, {
  foreignKey: "reservationId",
  as: "reservation",
});
ReservationTable.belongsTo(RestaurantTable, {
  foreignKey: "tableId",
  as: "table",
});
RestaurantTable.hasMany(ReservationTable, {
  foreignKey: "tableId",
  as: "assignments",
});

Reservation.hasMany(ReservationStatusHistory, {
  foreignKey: "reservationId",
  as: "history",
  onDelete: "CASCADE",
});
ReservationStatusHistory.belongsTo(Reservation, {
  foreignKey: "reservationId",
  as: "reservation",
});
ReservationStatusHistory.belongsTo(User, {
  foreignKey: "changedBy",
  as: "changedByUser",
});

// ── HR ───────────────────────────────────────────────────────────────────────
Department.hasMany(Position, { foreignKey: "departmentId", as: "positions" });
Position.belongsTo(Department, { foreignKey: "departmentId", as: "department" });

Department.hasMany(Employee, { foreignKey: "departmentId", as: "employees" });
Employee.belongsTo(Department, { foreignKey: "departmentId", as: "department" });
Position.hasMany(Employee, { foreignKey: "positionId", as: "employees" });
Employee.belongsTo(Position, { foreignKey: "positionId", as: "position" });

Employee.hasMany(Attendance, {
  foreignKey: "employeeId",
  as: "attendanceRecords",
});
Attendance.belongsTo(Employee, { foreignKey: "employeeId", as: "employee" });
Attendance.belongsTo(Shift, { foreignKey: "shiftId", as: "shift" });
Attendance.belongsTo(User, { foreignKey: "recordedBy", as: "recorder" });
Attendance.belongsTo(User, { foreignKey: "correctedBy", as: "corrector" });

Employee.hasMany(Shift, { foreignKey: "employeeId", as: "shifts" });
Shift.belongsTo(Employee, { foreignKey: "employeeId", as: "employee" });
Shift.belongsTo(User, { foreignKey: "createdBy", as: "creator" });

Employee.hasMany(LeaveRequest, {
  foreignKey: "employeeId",
  as: "leaveRequests",
});
LeaveRequest.belongsTo(Employee, { foreignKey: "employeeId", as: "employee" });
LeaveRequest.belongsTo(User, { foreignKey: "reviewedBy", as: "reviewer" });

Employee.hasMany(EmployeeStatusHistory, {
  foreignKey: "employeeId",
  as: "statusHistory",
  onDelete: "CASCADE",
});
EmployeeStatusHistory.belongsTo(Employee, {
  foreignKey: "employeeId",
  as: "employee",
});
EmployeeStatusHistory.belongsTo(User, {
  foreignKey: "changedBy",
  as: "changedByUser",
});

// ── Inventory ───────────────────────────────────────────────────────────────
InventoryCategory.hasMany(InventoryItem, {
  foreignKey: "categoryId",
  as: "items",
});
InventoryItem.belongsTo(InventoryCategory, {
  foreignKey: "categoryId",
  as: "category",
});

Supplier.hasMany(InventoryItem, { foreignKey: "supplierId", as: "items" });
InventoryItem.belongsTo(Supplier, { foreignKey: "supplierId", as: "supplier" });

Supplier.hasMany(StockMovement, {
  foreignKey: "supplierId",
  as: "deliveries",
});
StockMovement.belongsTo(Supplier, { foreignKey: "supplierId", as: "supplier" });

InventoryItem.hasMany(StockMovement, {
  foreignKey: "inventoryItemId",
  as: "movements",
});
StockMovement.belongsTo(InventoryItem, {
  foreignKey: "inventoryItemId",
  as: "item",
});
StockMovement.belongsTo(User, { foreignKey: "userId", as: "user" });

MenuItem.hasMany(Recipe, { foreignKey: "menuItemId", as: "recipeLines" });
Recipe.belongsTo(MenuItem, { foreignKey: "menuItemId", as: "menuItem" });
InventoryItem.hasMany(Recipe, {
  foreignKey: "inventoryItemId",
  as: "recipeLines",
});
Recipe.belongsTo(InventoryItem, {
  foreignKey: "inventoryItemId",
  as: "inventoryItem",
});

// ── POS ──────────────────────────────────────────────────────────────────────
MenuCategory.hasMany(MenuItem, { foreignKey: "categoryId", as: "items" });
MenuItem.belongsTo(MenuCategory, { foreignKey: "categoryId", as: "category" });

PosOrder.hasMany(PosOrderItem, {
  foreignKey: "orderId",
  as: "items",
  onDelete: "CASCADE",
});
PosOrderItem.belongsTo(PosOrder, { foreignKey: "orderId", as: "order" });
PosOrderItem.belongsTo(MenuItem, { foreignKey: "menuItemId", as: "menuItem" });

PosOrder.hasMany(Payment, { foreignKey: "orderId", as: "payments" });
Payment.belongsTo(PosOrder, { foreignKey: "orderId", as: "order" });
Payment.belongsTo(PosShift, { foreignKey: "shiftId", as: "shift" });

PosOrder.hasOne(PosReceipt, { foreignKey: "orderId", as: "receipt" });
PosReceipt.belongsTo(PosOrder, { foreignKey: "orderId", as: "order" });

PosOrder.hasMany(PosRefund, { foreignKey: "orderId", as: "refunds" });
PosRefund.belongsTo(PosOrder, { foreignKey: "orderId", as: "order" });
PosRefund.belongsTo(Payment, { foreignKey: "paymentId", as: "payment" });

PosOrder.belongsTo(Reservation, { foreignKey: "reservationId", as: "reservation" });
Reservation.hasMany(PosOrder, { foreignKey: "reservationId", as: "posOrders" });
PosOrder.belongsTo(RestaurantTable, { foreignKey: "tableId", as: "table" });
PosOrder.belongsTo(Employee, {
  foreignKey: "cashierEmployeeId",
  as: "cashier",
});
PosOrder.belongsTo(PosShift, { foreignKey: "shiftId", as: "shift" });
PosOrder.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
PosOrder.belongsTo(User, {
  foreignKey: "discountApprovedBy",
  as: "discountApprover",
});
PosOrder.belongsTo(User, { foreignKey: "voidedBy", as: "voider" });
PosOrder.belongsTo(User, {
  foreignKey: "kitchenCancelledBy",
  as: "kitchenCanceller",
});

// ── Payroll ─────────────────────────────────────────────────────────────────
PayrollPeriod.hasMany(PayrollItem, {
  foreignKey: "periodId",
  as: "items",
  onDelete: "CASCADE",
});
PayrollItem.belongsTo(PayrollPeriod, { foreignKey: "periodId", as: "period" });
PayrollItem.belongsTo(Employee, { foreignKey: "employeeId", as: "employee" });
Employee.hasMany(PayrollItem, {
  foreignKey: "employeeId",
  as: "payrollItems",
});
PayrollItem.hasMany(PayrollAdjustment, {
  foreignKey: "periodItemId",
  as: "adjustments",
  onDelete: "CASCADE",
});
PayrollAdjustment.belongsTo(PayrollItem, {
  foreignKey: "periodItemId",
  as: "item",
});
PayrollPeriod.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
PayrollPeriod.belongsTo(User, { foreignKey: "approvedBy", as: "approver" });
PayrollPeriod.belongsTo(User, { foreignKey: "paidBy", as: "payer" });
PayrollPeriod.belongsTo(User, { foreignKey: "submittedBy", as: "submitter" });

PosShift.belongsTo(Employee, { foreignKey: "employeeId", as: "employee" });
PosShift.belongsTo(User, { foreignKey: "openedBy", as: "openedByUser" });
PosShift.belongsTo(User, { foreignKey: "closedBy", as: "closedByUser" });
PosShift.hasMany(PosOrder, { foreignKey: "shiftId", as: "orders" });
PosShift.hasMany(Payment, { foreignKey: "shiftId", as: "payments" });
Employee.hasMany(PosShift, { foreignKey: "employeeId", as: "posShifts" });

export {
  sequelize,
  User,
  Role,
  RolePermission,
  Employee,
  AuditLog,
  Session,
  Setting,
  MenuItem,
  InventoryItem,
  InventoryCategory,
  Supplier,
  Recipe,
  StockMovement,
  Guest,
  RestaurantTable,
  Reservation,
  ReservationTable,
  ReservationStatusHistory,
  Department,
  Position,
  Attendance,
  Shift,
  LeaveType,
  LeaveRequest,
  EmployeeStatusHistory,
  MenuCategory,
  PosOrder,
  PosOrderItem,
  Payment,
  PosShift,
  PosReceipt,
  PosRefund,
  PosDocumentSequence,
  PayrollPeriod,
  PayrollItem,
  PayrollAdjustment,
};

export default {
  sequelize,
  User,
  Role,
  RolePermission,
  Employee,
  AuditLog,
  Session,
  Setting,
  MenuItem,
  InventoryItem,
  InventoryCategory,
  Supplier,
  Recipe,
  StockMovement,
  Guest,
  RestaurantTable,
  Reservation,
  ReservationTable,
  ReservationStatusHistory,
  Department,
  Position,
  Attendance,
  Shift,
  LeaveType,
  LeaveRequest,
  EmployeeStatusHistory,
  MenuCategory,
  PosOrder,
  PosOrderItem,
  Payment,
  PosShift,
  PosReceipt,
  PosRefund,
  PosDocumentSequence,
  PayrollPeriod,
  PayrollItem,
  PayrollAdjustment,
};
