import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Existing baseline table; a position always belongs to a department. */
export const Position = sequelize.define(
  "Position",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    departmentId: {
      type: DataTypes.INTEGER,
      field: "department_id",
      allowNull: false,
    },
    title: { type: DataTypes.STRING(100), allowNull: false },
    description: { type: DataTypes.STRING(255), allowNull: true },
  },
  {
    tableName: "positions",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
