import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Existing `employees` table, extended by P3 with separation fields.
 * One row per person; `users.employee_id` links an optional login account.
 * Sensitive columns (email, phone, address, emergency_contact, base_rate) are
 * surfaced only through HR-scoped views — see services/hrScope.js.
 */
export const Employee = sequelize.define(
  "Employee",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    employeeNo: { type: DataTypes.STRING(30), field: "employee_no", allowNull: false },
    firstName: { type: DataTypes.STRING(80), field: "first_name", allowNull: false },
    lastName: { type: DataTypes.STRING(80), field: "last_name", allowNull: false },
    email: { type: DataTypes.STRING(160), allowNull: true },
    phone: { type: DataTypes.STRING(40), allowNull: true },
    address: { type: DataTypes.STRING(255), allowNull: true },
    emergencyContact: {
      type: DataTypes.STRING(160),
      field: "emergency_contact",
      allowNull: true,
    },
    departmentId: { type: DataTypes.INTEGER, field: "department_id", allowNull: true },
    positionId: { type: DataTypes.INTEGER, field: "position_id", allowNull: true },
    hireDate: { type: DataTypes.DATEONLY, field: "hire_date", allowNull: true },
    status: {
      type: DataTypes.ENUM("active", "inactive", "on_leave"),
      allowNull: false,
      defaultValue: "active",
    },
    baseRate: {
      type: DataTypes.DECIMAL(10, 2),
      field: "base_rate",
      allowNull: true,
    },
    payType: {
      type: DataTypes.ENUM("hourly", "daily", "monthly"),
      field: "pay_type",
      allowNull: false,
      defaultValue: "hourly",
    },
    notes: { type: DataTypes.TEXT, allowNull: true },
    separationDate: {
      type: DataTypes.DATEONLY,
      field: "separation_date",
      allowNull: true,
    },
    separationReason: {
      type: DataTypes.STRING(255),
      field: "separation_reason",
      allowNull: true,
    },
    isSampleData: {
      type: DataTypes.BOOLEAN,
      field: "is_sample_data",
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    tableName: "employees",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
