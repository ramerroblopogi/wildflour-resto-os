import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Setting = sequelize.define(
  "Setting",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    key: { type: DataTypes.STRING(60), allowNull: false, unique: true },
    value: { type: DataTypes.TEXT, allowNull: true },
    group: { type: DataTypes.STRING(40), field: "group", allowNull: false, defaultValue: "general" },
    label: { type: DataTypes.STRING(120), allowNull: true },
    type: {
      type: DataTypes.ENUM("text", "number", "textarea", "time", "boolean"),
      allowNull: false,
      defaultValue: "text",
    },
  },
  {
    tableName: "settings",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
