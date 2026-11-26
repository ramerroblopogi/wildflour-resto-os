import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * A shift is a local wall-clock window on one business date.
 * `start_time` and `end_time` are TIME values in the configured HR timezone.
 * The baseline schema cannot express a shift that crosses midnight, so an
 * overnight shift is rejected at validation time rather than mis-stored.
 */
export const Shift = sequelize.define(
  "Shift",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    employeeId: {
      type: DataTypes.INTEGER,
      field: "employee_id",
      allowNull: false,
    },
    shiftDate: {
      type: DataTypes.DATEONLY,
      field: "shift_date",
      allowNull: false,
    },
    startTime: { type: DataTypes.TIME, field: "start_time", allowNull: false },
    endTime: { type: DataTypes.TIME, field: "end_time", allowNull: false },
    station: { type: DataTypes.STRING(60), allowNull: true },
    status: {
      type: DataTypes.ENUM("scheduled", "completed", "absent", "cancelled"),
      allowNull: false,
      defaultValue: "scheduled",
    },
    notes: { type: DataTypes.STRING(255), allowNull: true },
    createdBy: {
      type: DataTypes.INTEGER,
      field: "created_by",
      allowNull: true,
    },
  },
  {
    tableName: "shifts",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
