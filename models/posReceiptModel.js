import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Immutable receipt snapshot. It is written once when an order becomes paid
 * and is never updated afterwards, so a later void/refund cannot alter what the
 * guest received. This is an internal sales receipt, not a BIR/ATP invoice.
 */
export const PosReceipt = sequelize.define(
  "PosReceipt",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    receiptNo: {
      type: DataTypes.STRING(30),
      field: "receipt_no",
      allowNull: false,
      unique: true,
    },
    orderId: {
      type: DataTypes.INTEGER,
      field: "order_id",
      allowNull: false,
      unique: true,
    },
    orderNo: { type: DataTypes.STRING(30), field: "order_no", allowNull: false },
    cashierName: {
      type: DataTypes.STRING(160),
      field: "cashier_name",
      allowNull: true,
    },
    orderType: {
      type: DataTypes.STRING(20),
      field: "order_type",
      allowNull: false,
      defaultValue: "dine_in",
    },
    tableLabel: { type: DataTypes.STRING(30), field: "table_label", allowNull: true },
    guestLabel: { type: DataTypes.STRING(120), field: "guest_label", allowNull: true },
    subtotal: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    discountType: {
      type: DataTypes.STRING(20),
      field: "discount_type",
      allowNull: false,
      defaultValue: "none",
    },
    discountReference: {
      type: DataTypes.STRING(80),
      field: "discount_reference",
      allowNull: true,
    },
    discountAmount: {
      type: DataTypes.DECIMAL(10, 2),
      field: "discount_amount",
      allowNull: false,
      defaultValue: 0,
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
    amountTendered: {
      type: DataTypes.DECIMAL(10, 2),
      field: "amount_tendered",
      allowNull: true,
    },
    changeDue: {
      type: DataTypes.DECIMAL(10, 2),
      field: "change_due",
      allowNull: true,
    },
    paymentSummary: {
      type: DataTypes.STRING(255),
      field: "payment_summary",
      allowNull: true,
    },
    lines: { type: DataTypes.JSON, allowNull: false },
    payments: { type: DataTypes.JSON, allowNull: false },
    issuedBy: { type: DataTypes.INTEGER, field: "issued_by", allowNull: true },
    issuedAt: { type: DataTypes.DATE, field: "issued_at", allowNull: false },
  },
  {
    tableName: "pos_receipts",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
