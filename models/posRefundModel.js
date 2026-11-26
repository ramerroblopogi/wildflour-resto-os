import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** A refund against a paid order. P4 processes full-order refunds only. */
export const PosRefund = sequelize.define(
  "PosRefund",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    refundNo: {
      type: DataTypes.STRING(30),
      field: "refund_no",
      allowNull: false,
      unique: true,
    },
    orderId: { type: DataTypes.INTEGER, field: "order_id", allowNull: false },
    paymentId: { type: DataTypes.INTEGER, field: "payment_id", allowNull: true },
    method: {
      type: DataTypes.ENUM("cash", "gcash", "maya", "bank_transfer", "card_external"),
      allowNull: false,
      defaultValue: "cash",
    },
    amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
    reason: { type: DataTypes.STRING(255), allowNull: false },
    status: {
      type: DataTypes.ENUM("pending", "approved", "rejected", "processed"),
      allowNull: false,
      defaultValue: "processed",
    },
    requestedBy: { type: DataTypes.INTEGER, field: "requested_by", allowNull: true },
    approvedBy: { type: DataTypes.INTEGER, field: "approved_by", allowNull: true },
    approvedAt: { type: DataTypes.DATE, field: "approved_at", allowNull: true },
    processedAt: { type: DataTypes.DATE, field: "processed_at", allowNull: true },
  },
  {
    tableName: "pos_refunds",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
