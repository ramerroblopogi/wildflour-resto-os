import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Reusable guest profile. Reservations reference this row instead of
 * duplicating contact details. `phone` is stored as digits only.
 */
export const Guest = sequelize.define(
  "Guest",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(120), allowNull: false },
    email: { type: DataTypes.STRING(160), allowNull: true },
    phone: { type: DataTypes.STRING(40), allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    createdBy: { type: DataTypes.INTEGER, field: "created_by", allowNull: true },
  },
  {
    tableName: "guests",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
    indexes: [
      { fields: ["phone"], name: "guests_phone" },
      { fields: ["email"], name: "guests_email" },
      { fields: ["name"], name: "guests_name" },
    ],
  }
);

export { sequelize };
