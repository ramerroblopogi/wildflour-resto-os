import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * One payroll run for one date range. `config` stores the compensation rules
 * used for that run (hours per day, working days, overtime multiplier,
 * late/absence deduction switches) so a later configuration change cannot
 * silently alter a historical payroll.
 */
export const PayrollPeriod = sequelize.define(
  "PayrollPeriod",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    label: { type: DataTypes.STRING(120), allowNull: true },
    periodStart: { type: DataTypes.DATEONLY, field: "period_start", allowNull: false },
    periodEnd: { type: DataTypes.DATEONLY, field: "period_end", allowNull: false },
    payDate: { type: DataTypes.DATEONLY, field: "pay_date", allowNull: true },
    status: {
      type: DataTypes.ENUM("draft", "pending_approval", "approved", "paid", "cancelled"),
      allowNull: false,
      defaultValue: "draft",
    },
    config: { type: DataTypes.TEXT, allowNull: true },
    totalGross: { type: DataTypes.DECIMAL(12, 2), field: "total_gross", allowNull: false, defaultValue: 0 },
    totalDeductions: {
      type: DataTypes.DECIMAL(12, 2),
      field: "total_deductions",
      allowNull: false,
      defaultValue: 0,
    },
    totalNet: { type: DataTypes.DECIMAL(12, 2), field: "total_net", allowNull: false, defaultValue: 0 },
    notes: { type: DataTypes.STRING(255), allowNull: true },
    createdBy: { type: DataTypes.INTEGER, field: "created_by", allowNull: true },
    submittedBy: { type: DataTypes.INTEGER, field: "submitted_by", allowNull: true },
    submittedAt: { type: DataTypes.DATE, field: "submitted_at", allowNull: true },
    approvedBy: { type: DataTypes.INTEGER, field: "approved_by", allowNull: true },
    approvedAt: { type: DataTypes.DATE, field: "approved_at", allowNull: true },
    paidBy: { type: DataTypes.INTEGER, field: "paid_by", allowNull: true },
    paidAt: { type: DataTypes.DATE, field: "paid_at", allowNull: true },
  },
  {
    tableName: "payroll_periods",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
