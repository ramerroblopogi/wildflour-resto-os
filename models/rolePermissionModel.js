import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * The live schema stores permissions as one row per (role, module)
 * with four CRUD flags — not as a slug catalogue.
 */
export const RolePermission = sequelize.define(
  "RolePermission",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    roleId: { type: DataTypes.INTEGER, field: "role_id", allowNull: false },
    module: { type: DataTypes.STRING(40), allowNull: false },
    canView: {
      type: DataTypes.BOOLEAN,
      field: "can_view",
      allowNull: false,
      defaultValue: false,
    },
    canCreate: {
      type: DataTypes.BOOLEAN,
      field: "can_create",
      allowNull: false,
      defaultValue: false,
    },
    canUpdate: {
      type: DataTypes.BOOLEAN,
      field: "can_update",
      allowNull: false,
      defaultValue: false,
    },
    canDelete: {
      type: DataTypes.BOOLEAN,
      field: "can_delete",
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    tableName: "role_permissions",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
    indexes: [{ unique: true, fields: ["role_id", "module"] }],
  }
);

export { sequelize };
