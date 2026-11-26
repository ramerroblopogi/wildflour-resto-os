import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Existing suppliers table used by inventory receiving and supplier history. */
export const Supplier = sequelize.define(
  "Supplier",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(120), allowNull: false, unique: true },
    contactPerson: {
      type: DataTypes.STRING(120),
      field: "contact_person",
      allowNull: true,
    },
    email: { type: DataTypes.STRING(160), allowNull: true },
    phone: { type: DataTypes.STRING(40), allowNull: true },
    address: { type: DataTypes.STRING(255), allowNull: true },
    notes: { type: DataTypes.STRING(255), allowNull: true },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    tableName: "suppliers",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
