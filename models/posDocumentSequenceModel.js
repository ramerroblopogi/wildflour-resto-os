import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Daily counter per document scope (order/receipt/refund). The business date is
 * the Asia/Manila calendar date, while timestamps remain UTC.
 */
export const PosDocumentSequence = sequelize.define(
  "PosDocumentSequence",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    scope: { type: DataTypes.STRING(20), allowNull: false },
    businessDate: {
      type: DataTypes.DATEONLY,
      field: "business_date",
      allowNull: false,
    },
    lastValue: {
      type: DataTypes.INTEGER,
      field: "last_value",
      allowNull: false,
      defaultValue: 0,
    },
  },
  {
    tableName: "pos_document_sequences",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
