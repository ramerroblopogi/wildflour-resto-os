import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Existing `menu_categories` table — read-only in P4 (menu admin is P6). */
export const MenuCategory = sequelize.define(
  "MenuCategory",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(80), allowNull: false },
    description: { type: DataTypes.STRING(255), allowNull: true },
    sortOrder: {
      type: DataTypes.INTEGER,
      field: "sort_order",
      allowNull: false,
      defaultValue: 0,
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    tableName: "menu_categories",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
