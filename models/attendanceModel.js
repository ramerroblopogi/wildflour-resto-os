import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * One row per employee per working day.
 * `work_date` is the business date in the configured HR timezone (Asia/Manila);
 * `time_in` / `time_out` are stored as UTC instants like every other DATETIME
 * column in this installation.
 */
export const Attendance = sequelize.define(
  "Attendance",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    employeeId: {
      type: DataTypes.INTEGER,
      field: "employee_id",
      allowNull: false,
    },
    workDate: { type: DataTypes.DATEONLY, field: "work_date", allowNull: false },
    timeIn: { type: DataTypes.DATE, field: "time_in", allowNull: true },
    timeOut: { type: DataTypes.DATE, field: "time_out", allowNull: true },
    status: {
      type: DataTypes.ENUM("present", "late", "absent", "half_day", "on_leave"),
      allowNull: false,
      defaultValue: "present",
    },
    notes: { type: DataTypes.STRING(255), allowNull: true },
    recordedBy: {
      type: DataTypes.INTEGER,
      field: "recorded_by",
      allowNull: true,
    },
    shiftId: { type: DataTypes.INTEGER, field: "shift_id", allowNull: true },
    lateMinutes: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "late_minutes",
      allowNull: false,
      defaultValue: 0,
    },
    undertimeMinutes: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "undertime_minutes",
      allowNull: false,
      defaultValue: 0,
    },
    workedMinutes: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "worked_minutes",
      allowNull: true,
    },
    breakStartedAt: {
      type: DataTypes.DATE,
      field: "break_started_at",
      allowNull: true,
    },
    breakEndedAt: {
      type: DataTypes.DATE,
      field: "break_ended_at",
      allowNull: true,
    },
    breakMinutes: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "break_minutes",
      allowNull: false,
      defaultValue: 0,
    },
    overtimeMinutes: {
      type: DataTypes.INTEGER.UNSIGNED,
      field: "overtime_minutes",
      allowNull: false,
      defaultValue: 0,
    },
    isCorrected: {
      type: DataTypes.BOOLEAN,
      field: "is_corrected",
      allowNull: false,
      defaultValue: false,
    },
    correctedBy: {
      type: DataTypes.INTEGER,
      field: "corrected_by",
      allowNull: true,
    },
    correctionReason: {
      type: DataTypes.STRING(255),
      field: "correction_reason",
      allowNull: true,
    },
  },
  {
    tableName: "attendance",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
