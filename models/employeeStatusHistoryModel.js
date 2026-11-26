import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Append-only employment-status timeline for one employee. */
export const EmployeeStatusHistory = sequelize.define(
  "EmployeeStatusHistory",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    employeeId: {
      type: DataTypes.INTEGER,
      field: "employee_id",
      allowNull: false,
    },
    fromStatus: {
      type: DataTypes.STRING(20),
      field: "from_status",
      allowNull: true,
    },
    toStatus: { type: DataTypes.STRING(20), field: "to_status", allowNull: false },
    reason: { type: DataTypes.STRING(255), allowNull: true },
    changedBy: {
      type: DataTypes.INTEGER,
      field: "changed_by",
      allowNull: true,
    },
    effectiveDate: {
      type: DataTypes.DATEONLY,
      field: "effective_date",
      allowNull: true,
    },
  },
  {
    tableName: "employee_status_history",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
