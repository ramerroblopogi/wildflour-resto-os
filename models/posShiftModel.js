import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Cashier till session. A shift belongs to one active employee and one
 * terminal; the UNIQUE expression index added in migration 005 enforces at most
 * one open shift per terminal at the database level.
 */
export const PosShift = sequelize.define(
  "PosShift",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    employeeId: {
      type: DataTypes.INTEGER,
      field: "employee_id",
      allowNull: false,
    },
    terminal: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "POS-1" },
    openedBy: { type: DataTypes.INTEGER, field: "opened_by", allowNull: true },
    openedAt: { type: DataTypes.DATE, field: "opened_at", allowNull: false },
    closedAt: { type: DataTypes.DATE, field: "closed_at", allowNull: true },
    closedBy: { type: DataTypes.INTEGER, field: "closed_by", allowNull: true },
    openingFloat: {
      type: DataTypes.DECIMAL(10, 2),
      field: "opening_float",
      allowNull: false,
      defaultValue: 0,
    },
    closingCash: {
      type: DataTypes.DECIMAL(10, 2),
      field: "closing_cash",
      allowNull: true,
    },
    expectedCash: {
      type: DataTypes.DECIMAL(10, 2),
      field: "expected_cash",
      allowNull: true,
    },
    variance: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
    status: {
      type: DataTypes.ENUM("open", "closed"),
      allowNull: false,
      defaultValue: "open",
    },
    notes: { type: DataTypes.STRING(255), allowNull: true },
  },
  {
    tableName: "pos_shifts",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
