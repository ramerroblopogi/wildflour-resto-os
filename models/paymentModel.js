import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * A recorded payment. Nothing here is processed by a gateway: cash is counted
 * at the till and e-wallet/bank/card rows store the operator-supplied reference
 * number only — never raw card data.
 */
export const Payment = sequelize.define(
  "Payment",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    orderId: { type: DataTypes.INTEGER, field: "order_id", allowNull: false },
    shiftId: { type: DataTypes.INTEGER, field: "shift_id", allowNull: true },
    method: {
      type: DataTypes.ENUM("cash", "gcash", "maya", "bank_transfer", "card_external"),
      allowNull: false,
      defaultValue: "cash",
    },
    amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
    tendered: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
    changeDue: {
      type: DataTypes.DECIMAL(10, 2),
      field: "change_due",
      allowNull: true,
    },
    referenceNo: {
      type: DataTypes.STRING(80),
      field: "reference_no",
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM("recorded", "voided", "refunded"),
      allowNull: false,
      defaultValue: "recorded",
    },
    processedBy: {
      type: DataTypes.INTEGER,
      field: "processed_by",
      allowNull: true,
    },
    notes: { type: DataTypes.STRING(255), allowNull: true },
    paidAt: { type: DataTypes.DATE, field: "paid_at", allowNull: true },
    requestKey: {
      type: DataTypes.CHAR(64),
      field: "request_key",
      allowNull: true,
    },
  },
  {
    tableName: "payments",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
