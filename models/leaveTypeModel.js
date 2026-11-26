import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Configurable leave policy. `code` mirrors the leave_requests.leave_type enum
 * so a request never needs a second source of truth for its type.
 *
 * A NULL `annual_allowance_days` means "no configured entitlement": balances are
 * then informational only and the server does not block requests on balance.
 */
export const LeaveType = sequelize.define(
  "LeaveType",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    code: { type: DataTypes.STRING(30), allowNull: false, unique: true },
    name: { type: DataTypes.STRING(80), allowNull: false },
    description: { type: DataTypes.STRING(255), allowNull: true },
    isPaid: {
      type: DataTypes.BOOLEAN,
      field: "is_paid",
      allowNull: false,
      defaultValue: false,
    },
    annualAllowanceDays: {
      type: DataTypes.DECIMAL(6, 2),
      field: "annual_allowance_days",
      allowNull: true,
    },
    maxDaysPerRequest: {
      type: DataTypes.DECIMAL(6, 2),
      field: "max_days_per_request",
      allowNull: true,
    },
    requiresApproval: {
      type: DataTypes.BOOLEAN,
      field: "requires_approval",
      allowNull: false,
      defaultValue: true,
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    tableName: "leave_types",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
