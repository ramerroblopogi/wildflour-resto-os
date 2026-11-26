import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Immutable line snapshot: the menu name and price at the time of sale. */
export const PosOrderItem = sequelize.define(
  "PosOrderItem",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    orderId: { type: DataTypes.INTEGER, field: "order_id", allowNull: false },
    menuItemId: {
      type: DataTypes.INTEGER,
      field: "menu_item_id",
      allowNull: false,
    },
    itemName: { type: DataTypes.STRING(120), field: "item_name", allowNull: false },
    unitPrice: {
      type: DataTypes.DECIMAL(10, 2),
      field: "unit_price",
      allowNull: false,
    },
    quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    lineTotal: {
      type: DataTypes.DECIMAL(10, 2),
      field: "line_total",
      allowNull: false,
    },
    notes: { type: DataTypes.STRING(255), allowNull: true },
    isTaxable: {
      type: DataTypes.BOOLEAN,
      field: "is_taxable",
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    tableName: "pos_order_items",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
