import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** A single reviewer-entered allowance or deduction on one payroll line. */
export const PayrollAdjustment = sequelize.define(
  "PayrollAdjustment",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    periodItemId: {
      type: DataTypes.INTEGER,
      field: "period_item_id",
      allowNull: false,
    },
    kind: { type: DataTypes.ENUM("allowance", "deduction"), allowNull: false },
    label: { type: DataTypes.STRING(120), allowNull: false },
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    note: { type: DataTypes.STRING(255), allowNull: true },
    createdBy: { type: DataTypes.INTEGER, field: "created_by", allowNull: true },
  },
  {
    tableName: "payroll_adjustments",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
