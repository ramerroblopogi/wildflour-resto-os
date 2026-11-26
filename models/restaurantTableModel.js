import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Existing restaurant_tables table. Capacity is the sum used for combined tables. */
export const RestaurantTable = sequelize.define(
  "RestaurantTable",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    label: { type: DataTypes.STRING(30), allowNull: false, unique: true },
    capacity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 2 },
    zone: { type: DataTypes.STRING(60), allowNull: true },
    status: {
      type: DataTypes.ENUM("available", "reserved", "occupied", "inactive"),
      allowNull: false,
      defaultValue: "available",
    },
    notes: { type: DataTypes.STRING(255), allowNull: true },
  },
  {
    tableName: "restaurant_tables",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
