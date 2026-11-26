import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Maps the existing `users` table (snake_case, created outside XianFire).
 * `employee_id` is a nullable link to HR records; admins need not be employees.
 */
export const User = sequelize.define(
  "User",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(120), allowNull: false },
    email: {
      type: DataTypes.STRING(160),
      allowNull: false,
      unique: true,
      validate: { isEmail: true },
    },
    password: { type: DataTypes.STRING(120), allowNull: false },
    roleId: { type: DataTypes.INTEGER, field: "role_id", allowNull: true },
    employeeId: { type: DataTypes.INTEGER, field: "employee_id", allowNull: true },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
    lastLoginAt: { type: DataTypes.DATE, field: "last_login_at", allowNull: true },
    createdBy: { type: DataTypes.INTEGER, field: "created_by", allowNull: true },
    failedLoginCount: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "failed_login_count",
      allowNull: false,
      defaultValue: 0,
    },
    lockedUntil: { type: DataTypes.DATE, field: "locked_until", allowNull: true },
    passwordChangedAt: {
      type: DataTypes.DATE,
      field: "password_changed_at",
      allowNull: true,
    },
  },
  {
    tableName: "users",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
