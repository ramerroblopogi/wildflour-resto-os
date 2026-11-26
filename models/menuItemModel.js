import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const MenuItem = sequelize.define(
  "MenuItem",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    categoryId: { type: DataTypes.INTEGER, field: "category_id", allowNull: true },
    name: { type: DataTypes.STRING(120), allowNull: false },
    description: { type: DataTypes.STRING(400), allowNull: true },
    sku: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    price: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
    isAvailable: {
      type: DataTypes.BOOLEAN,
      field: "is_available",
      allowNull: false,
      defaultValue: true,
    },
    isTaxable: {
      type: DataTypes.BOOLEAN,
      field: "is_taxable",
      allowNull: false,
      defaultValue: true,
    },
    isSampleData: {
      type: DataTypes.BOOLEAN,
      field: "is_sample_data",
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    tableName: "menu_items",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
