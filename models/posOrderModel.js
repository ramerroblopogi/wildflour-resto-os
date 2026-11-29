import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * POS order header. Prices are VAT-inclusive; subtotal/discount/tax/total are
 * stored as recomputed server-side values, never trusted from the browser.
 * status: open → paid, or open → voided, or paid → refunded. `completed` is a
 * legacy enum member kept for compatibility and is never written by P4.
 */
export const PosOrder = sequelize.define(
  "PosOrder",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    orderNo: { type: DataTypes.STRING(30), field: "order_no", allowNull: false, unique: true },
    orderType: {
      type: DataTypes.ENUM("dine_in", "takeaway"),
      field: "order_type",
      allowNull: false,
      defaultValue: "dine_in",
    },
    tableId: { type: DataTypes.INTEGER, field: "table_id", allowNull: true },
    reservationId: {
      type: DataTypes.INTEGER,
      field: "reservation_id",
      allowNull: true,
    },
    // Guard column: equals reservationId while the order is active and is
    // cleared on void/refund. UNIQUE keeps one active order per reservation.
    activeReservationKey: {
      type: DataTypes.INTEGER,
      field: "active_reservation_key",
      allowNull: true,
    },
    cashierEmployeeId: {
      type: DataTypes.INTEGER,
      field: "cashier_employee_id",
      allowNull: true,
    },
    shiftId: { type: DataTypes.INTEGER, field: "shift_id", allowNull: true },
    status: {
      type: DataTypes.ENUM("open", "completed", "paid", "voided", "refunded"),
      allowNull: false,
      defaultValue: "open",
    },
    guestLabel: { type: DataTypes.STRING(120), field: "guest_label", allowNull: true },
    subtotal: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    discountType: {
      type: DataTypes.ENUM("none", "senior", "pwd", "promo", "other"),
      field: "discount_type",
      allowNull: false,
      defaultValue: "none",
    },
    discountRate: {
      type: DataTypes.DECIMAL(5, 2),
      field: "discount_rate",
      allowNull: false,
      defaultValue: 0,
    },
    discountAmount: {
      type: DataTypes.DECIMAL(10, 2),
      field: "discount_amount",
      allowNull: false,
      defaultValue: 0,
    },
    discountStatus: {
      type: DataTypes.ENUM("not_required", "pending", "approved", "rejected"),
      field: "discount_status",
      allowNull: false,
      defaultValue: "not_required",
    },
    discountReference: {
      type: DataTypes.STRING(80),
      field: "discount_reference",
      allowNull: true,
    },
    discountHolderName: {
      type: DataTypes.STRING(120),
      field: "discount_holder_name",
      allowNull: true,
    },
    discountApprovedBy: {
      type: DataTypes.INTEGER,
      field: "discount_approved_by",
      allowNull: true,
    },
    discountApprovedAt: {
      type: DataTypes.DATE,
      field: "discount_approved_at",
      allowNull: true,
    },
    taxRate: {
      type: DataTypes.DECIMAL(5, 2),
      field: "tax_rate",
      allowNull: false,
      defaultValue: 0,
    },
    taxAmount: {
      type: DataTypes.DECIMAL(10, 2),
      field: "tax_amount",
      allowNull: false,
      defaultValue: 0,
    },
    serviceCharge: {
      type: DataTypes.DECIMAL(10, 2),
      field: "service_charge",
      allowNull: false,
      defaultValue: 0,
    },
    total: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    notes: { type: DataTypes.STRING(400), allowNull: true },
    stockDeductedAt: {
      type: DataTypes.DATE,
      field: "stock_deducted_at",
      allowNull: true,
    },
    stockRestoredAt: {
      type: DataTypes.DATE,
      field: "stock_restored_at",
      allowNull: true,
    },
    stockFlag: {
      type: DataTypes.ENUM("none", "missing_recipe", "negative_balance"),
      field: "stock_flag",
      allowNull: false,
      defaultValue: "none",
    },
    createdBy: { type: DataTypes.INTEGER, field: "created_by", allowNull: true },
    kitchenStatus: {
      type: DataTypes.ENUM(
        "pending",
        "accepted",
        "preparing",
        "ready",
        "completed",
        "cancelled"
      ),
      field: "kitchen_status",
      allowNull: false,
      defaultValue: "pending",
    },
    kitchenPriority: {
      type: DataTypes.ENUM("normal", "rush"),
      field: "kitchen_priority",
      allowNull: false,
      defaultValue: "normal",
    },
    kitchenAcceptedAt: {
      type: DataTypes.DATE,
      field: "kitchen_accepted_at",
      allowNull: true,
    },
    kitchenStartedAt: {
      type: DataTypes.DATE,
      field: "kitchen_started_at",
      allowNull: true,
    },
    kitchenReadyAt: {
      type: DataTypes.DATE,
      field: "kitchen_ready_at",
      allowNull: true,
    },
    kitchenCompletedAt: {
      type: DataTypes.DATE,
      field: "kitchen_completed_at",
      allowNull: true,
    },
    kitchenCancelledAt: {
      type: DataTypes.DATE,
      field: "kitchen_cancelled_at",
      allowNull: true,
    },
    kitchenCancelledBy: {
      type: DataTypes.INTEGER,
      field: "kitchen_cancelled_by",
      allowNull: true,
    },
    kitchenCancelReason: {
      type: DataTypes.STRING(255),
      field: "kitchen_cancel_reason",
      allowNull: true,
    },
    completedAt: { type: DataTypes.DATE, field: "completed_at", allowNull: true },
    voidedAt: { type: DataTypes.DATE, field: "voided_at", allowNull: true },
    voidReason: { type: DataTypes.STRING(255), field: "void_reason", allowNull: true },
    voidedBy: { type: DataTypes.INTEGER, field: "voided_by", allowNull: true },
  },
  {
    tableName: "pos_orders",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
