import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Existing leave workflow table. `days_count` (added by 004) stores the
 * inclusive calendar-day span so balances never depend on re-computing ranges.
 */
export const LeaveRequest = sequelize.define(
  "LeaveRequest",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    employeeId: {
      type: DataTypes.INTEGER,
      field: "employee_id",
      allowNull: false,
    },
    // Migration 004 widened this from a fixed ENUM to VARCHAR(30) so leave
    // types stay configurable; the value is validated against `leave_types`.
    leaveType: {
      type: DataTypes.STRING(30),
      field: "leave_type",
      allowNull: false,
      defaultValue: "vacation",
    },
    startDate: {
      type: DataTypes.DATEONLY,
      field: "start_date",
      allowNull: false,
    },
    endDate: { type: DataTypes.DATEONLY, field: "end_date", allowNull: false },
    daysCount: {
      type: DataTypes.DECIMAL(6, 2),
      field: "days_count",
      allowNull: true,
      // DECIMAL comes back from MySQL as a string ("2.00"), which would render
      // verbatim in the views. Expose it as a number so 2 days displays as 2.
      get() {
        const value = this.getDataValue("daysCount");
        return value === null || value === undefined ? null : Number(value);
      },
    },
    reason: { type: DataTypes.STRING(500), allowNull: true },
    status: {
      type: DataTypes.ENUM("pending", "approved", "rejected", "cancelled"),
      allowNull: false,
      defaultValue: "pending",
    },
    reviewedBy: {
      type: DataTypes.INTEGER,
      field: "reviewed_by",
      allowNull: true,
    },
    reviewedAt: {
      type: DataTypes.DATE,
      field: "reviewed_at",
      allowNull: true,
    },
    reviewNotes: {
      type: DataTypes.STRING(255),
      field: "review_notes",
      allowNull: true,
    },
  },
  {
    tableName: "leave_requests",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
