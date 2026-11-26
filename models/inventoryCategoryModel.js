import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Optional grouping for ingredients and supplies (e.g. Dry goods, Dairy). */
export const InventoryCategory = sequelize.define(
  "InventoryCategory",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(80), allowNull: false, unique: true },
    description: { type: DataTypes.STRING(255), allowNull: true },
  },
  {
    tableName: "inventory_categories",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
