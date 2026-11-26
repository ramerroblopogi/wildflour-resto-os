import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Existing baseline table; HR reads it for employee assignment dropdowns. */
export const Department = sequelize.define(
  "Department",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(80), allowNull: false, unique: true },
    description: { type: DataTypes.STRING(255), allowNull: true },
  },
  {
    tableName: "departments",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
