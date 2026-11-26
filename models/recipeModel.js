import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Ingredient requirement for one menu item. `quantity` is expressed in the
 * inventory item's own unit, so POS consumption needs no runtime conversion.
 */
export const Recipe = sequelize.define(
  "Recipe",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    menuItemId: {
      type: DataTypes.INTEGER,
      field: "menu_item_id",
      allowNull: false,
    },
    inventoryItemId: {
      type: DataTypes.INTEGER,
      field: "inventory_item_id",
      allowNull: false,
    },
    quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
  },
  {
    tableName: "recipes",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
