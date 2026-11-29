import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * One employee's payroll line for a period. Amounts are the computed values;
 * `snapshot` preserves the full breakdown after approval so a later attendance
 * correction or rate change cannot rewrite paid history.
 */
export const PayrollItem = sequelize.define(
  "PayrollItem",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    periodId: { type: DataTypes.INTEGER, field: "period_id", allowNull: false },
    employeeId: { type: DataTypes.INTEGER, field: "employee_id", allowNull: false },
    employeeNo: { type: DataTypes.STRING(30), field: "employee_no", allowNull: false },
    employeeName: { type: DataTypes.STRING(160), field: "employee_name", allowNull: false },
    payType: { type: DataTypes.STRING(20), field: "pay_type", allowNull: false },
    baseRate: { type: DataTypes.DECIMAL(10, 2), field: "base_rate", allowNull: true },
    daysWorked: { type: DataTypes.DECIMAL(6, 2), field: "days_worked", allowNull: false, defaultValue: 0 },
    hoursWorked: { type: DataTypes.DECIMAL(8, 2), field: "hours_worked", allowNull: false, defaultValue: 0 },
    overtimeMinutes: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "overtime_minutes",
      allowNull: false,
      defaultValue: 0,
    },
    lateMinutes: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "late_minutes",
      allowNull: false,
      defaultValue: 0,
    },
    absentDays: { type: DataTypes.DECIMAL(6, 2), field: "absent_days", allowNull: false, defaultValue: 0 },
    basicPay: { type: DataTypes.DECIMAL(12, 2), field: "basic_pay", allowNull: false, defaultValue: 0 },
    overtimePay: { type: DataTypes.DECIMAL(12, 2), field: "overtime_pay", allowNull: false, defaultValue: 0 },
    allowancesTotal: {
      type: DataTypes.DECIMAL(12, 2),
      field: "allowances_total",
      allowNull: false,
      defaultValue: 0,
    },
    deductionsTotal: {
      type: DataTypes.DECIMAL(12, 2),
      field: "deductions_total",
      allowNull: false,
      defaultValue: 0,
    },
    grossPay: { type: DataTypes.DECIMAL(12, 2), field: "gross_pay", allowNull: false, defaultValue: 0 },
    netPay: { type: DataTypes.DECIMAL(12, 2), field: "net_pay", allowNull: false, defaultValue: 0 },
    configurationComplete: {
      type: DataTypes.BOOLEAN,
      field: "configuration_complete",
      allowNull: false,
      defaultValue: true,
    },
    warnings: { type: DataTypes.TEXT, allowNull: true },
    snapshot: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    tableName: "payroll_items",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
